import { describe, expect, it } from 'vitest';
import type { IFileStorage, IFileMetadata } from '@infrastructure/storage/interfaces/IFileStorage';
import { OutputService, createPrintableHtml } from '../OutputService';

class MemoryFiles implements IFileStorage {
  readonly data = new Map<string, Blob>();
  async initialize(): Promise<void> {}
  async upload(path: string, data: Blob | ArrayBuffer): Promise<void> { this.data.set(path, data instanceof Blob ? data : new Blob([data])); }
  async download(path: string): Promise<Blob> { const v = this.data.get(path); if (!v) throw new Error('missing'); return v; }
  async delete(path: string): Promise<void> { this.data.delete(path); }
  async exists(path: string): Promise<boolean> { return this.data.has(path); }
  async getMetadata(path: string): Promise<IFileMetadata> { const b = await this.download(path); return { path, size: b.size, contentType: b.type, lastModified: new Date() }; }
  async readChunk(path: string, start: number, end: number): Promise<ArrayBuffer> { return (await this.download(path)).slice(start, end).arrayBuffer(); }
  async listFiles(dir: string): Promise<string[]> { return [...this.data.keys()].filter((p) => p.startsWith(dir)); }
  async createDirectory(): Promise<void> {}
  async deleteDirectory(dir: string): Promise<void> { for (const p of await this.listFiles(dir)) this.data.delete(p); }
}

describe('OutputService', () => {
  it('持久化有序分片并组装 Markdown 文件', async () => {
    const files = new MemoryFiles(); const service = new OutputService(files);
    const task = await service.create({ filename: '题目集', format: 'markdown', title: '围棋题目集' });
    await service.append(task.id, '# 第一章\n');
    await service.append(task.id, '题目正文');
    const done = await service.finalize(task.id);
    expect(done.status).toBe('completed');
    const file = await service.getFile(task.id);
    expect(await file.blob.text()).toBe('# 第一章\n题目正文');
    expect(done.filename).toBe('题目集.md');
    expect(await files.exists(`outputs/${task.id}/chunks/000000`)).toBe(false);
  });

  it('输出任务元数据同步持久化到现有 outputs KV 域', async () => {
    const values = new Map<string, unknown>();
    const kv = {
      put: async (_domain: string, key: string, value: unknown) => { values.set(key, value); return { ok: true }; },
      readRaw: async (_domain: string, key: string) => values.get(key) ?? null,
    } as never;
    const service = new OutputService(new MemoryFiles(), kv);
    const task = await service.create({ filename: 'report', format: 'markdown' });
    expect(values.get(task.id)).toMatchObject({ status: 'writing', format: 'markdown' });
    await service.append(task.id, 'body');
    await service.finalize(task.id);
    expect(values.get(task.id)).toMatchObject({ status: 'completed', filePath: `outputs/${task.id}/report.md` });
  });

  it('实时报告文件生成状态和 Unicode 字符数，不把展示回调耦合到持久化', async () => {
    const service = new OutputService(new MemoryFiles());
    const updates: Array<{ filename: string; characters: number; status: string }> = [];
    service.setProgressListener((progress) => updates.push({
      filename: progress.filename, characters: progress.characters, status: progress.status,
    }));
    const task = await service.create({ filename: '试题', format: 'markdown' });
    await service.append(task.id, '# 标题\n');
    await service.append(task.id, '围棋😀');
    const done = await service.finalize(task.id);
    expect(done.characters).toBe(Array.from('# 标题\n围棋😀').length);
    expect(updates).toEqual([
      { filename: '试题.md', characters: 0, status: 'writing' },
      { filename: '试题.md', characters: Array.from('# 标题\n').length, status: 'writing' },
      { filename: '试题.md', characters: Array.from('# 标题\n围棋😀').length, status: 'writing' },
      { filename: '试题.md', characters: Array.from('# 标题\n围棋😀').length, status: 'completed' },
    ]);
  });

  it('拒绝空分片、过大分片以及完成后追加', async () => {
    const service = new OutputService(new MemoryFiles());
    const task = await service.create({ filename: 'a', format: 'csv' });
    await expect(service.append(task.id, '')).rejects.toThrow(/不能为空/);
    await expect(service.append(task.id, 'x'.repeat(256 * 1024 + 1))).rejects.toThrow(/分片不能超过/);
    await service.append(task.id, 'a,b'); await service.finalize(task.id);
    await expect(service.append(task.id, 'c,d')).rejects.toThrow(/已完成/);
  });

  it('结构化数据可直接写成 CSV', async () => {
    const service = new OutputService(new MemoryFiles());
    const task = await service.create({ filename: 'records', format: 'csv' });
    await service.appendData(task.id, [{ name: '甲', score: 9 }, { name: '乙', score: 10 }]);
    await service.finalize(task.id);
    const content = await (await service.getFile(task.id)).blob.text();
    expect(content).toContain('"name","score"');
    expect(content).toContain('"甲","9"');
  });

  it('结构化 JSON 多批次追加组装成有效 JSON 数组', async () => {
    const service = new OutputService(new MemoryFiles());
    const task = await service.create({ filename: 'items', format: 'json' });
    await service.appendData(task.id, { id: 1, name: '甲' });
    await service.appendData(task.id, { id: 2, name: '乙' });
    await service.finalize(task.id);
    const content = await (await service.getFile(task.id)).blob.text();
    expect(JSON.parse(content)).toEqual([{ id: 1, name: '甲' }, { id: 2, name: '乙' }]);
  });

  it('CSV 后续批次字段与首批表头不一致时拒绝写入', async () => {
    const service = new OutputService(new MemoryFiles());
    const task = await service.create({ filename: 'records', format: 'csv' });
    await service.appendData(task.id, [{ name: '甲', score: 9 }]);
    await expect(service.appendData(task.id, [{ name: '乙', rank: 1 }])).rejects.toThrow(/未声明字段/);
  });

  it('CSV 多批次追加只生成一次表头', async () => {
    const service = new OutputService(new MemoryFiles());
    const task = await service.create({ filename: 'records', format: 'csv' });
    await service.appendData(task.id, [{ name: '甲', score: 9 }]);
    await service.appendData(task.id, [{ name: '乙', score: 10 }]);
    await service.finalize(task.id);
    const content = await (await service.getFile(task.id)).blob.text();
    expect(content.match(/"name","score"/g)).toHaveLength(1);
    expect(content).toContain('"乙","10"');
  });

  it('独立 Markdown 转换使用 GFM 解析表格等语法，并生成安全的 A4 HTML', () => {
    const markdown = [
      '# 对阵表',
      '',
      '| 台次 | 黑方 | 白方 | 结果 |',
      '|:---:|:---|---:|:---:|',
      '| 1 | 张三 | 李四 | 黑胜 |',
      '| 2 | 王五 | 赵六 | 白胜 |',
      '',
      '- [x] 已完成',
      '- 普通项目',
      '  - **子项目**',
      '',
      '~~旧结果~~ 与 `新结果`',
      '',
      '<script>alert(1)</script>',
    ].join('\n');
    const html = createPrintableHtml('<报告>', markdown, 'markdown');
    expect(html).toContain('@page{size:A4;margin:20mm 18mm 20mm 18mm}');
    expect(html).toContain('@media print');
    expect(html).toContain('&lt;报告&gt;');
    expect(html).toContain('<table>');
    expect(html).toContain('<th align="center">台次</th>');
    expect(html).toContain('<th align="right">白方</th>');
    expect(html).toContain('<th align="center">结果</th>');
    expect(html).toContain('<td align="left">张三</td>');
    expect(html).toContain('<input');
    expect(html).toContain('<del>旧结果</del>');
    expect(html).toContain('<strong>子项目</strong>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert');
  });

  it('HTML 输出任务原样保存 HTML，不做 Markdown 转换或转义', async () => {
    const service = new OutputService(new MemoryFiles());
    const task = await service.create({ filename: 'page', format: 'html' });
    const source = '<!doctype html><html><body><h1>题目</h1></body></html>';
    await service.append(task.id, source);
    await service.finalize(task.id);
    expect(await (await service.getFile(task.id)).blob.text()).toBe(source);
  });
});
