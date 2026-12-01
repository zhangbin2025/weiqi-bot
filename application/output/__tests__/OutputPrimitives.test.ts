import { describe, expect, it } from 'vitest';
import type { IFileStorage } from '@infrastructure/storage/interfaces/IFileStorage';
import { OutputService } from '../OutputService';
import { createOutputPrimitives } from '../OutputPrimitives';

class Files implements IFileStorage {
  private values = new Map<string, Blob>();
  async initialize() {} async upload(p: string, d: Blob | ArrayBuffer) { this.values.set(p, d instanceof Blob ? d : new Blob([d])); }
  async download(p: string) { const b=this.values.get(p); if(!b) throw Error('missing'); return b; }
  async delete(p: string) { this.values.delete(p); } async exists(p: string) { return this.values.has(p); }
  async getMetadata(p: string) { const b=await this.download(p); return { path:p,size:b.size,contentType:b.type,lastModified:new Date() }; }
  async readChunk(p: string,s: number,e: number) { return (await this.download(p)).slice(s,e).arrayBuffer(); }
  async listFiles(p: string) { return [...this.values.keys()].filter(x=>x.startsWith(p)); }
  async createDirectory() {} async deleteDirectory(p: string) { for(const x of await this.listFiles(p)) this.values.delete(x); }
}

describe('LLM output primitives', () => {
  it('creates, appends and finalizes as an assistant file attachment without triggering a download', async () => {
    const service = new OutputService(new Files());
    const primitives = new Map(createOutputPrimitives(service).map((p) => [p.name, p]));
    const create = primitives.get('output_create')!;
    const append = primitives.get('output_append')!;
    const finalize = primitives.get('output_finalize')!;
    const created = await create.execute({ filename: '题目集', format: 'html', title: '围棋题目集' });
    expect(created.ok).toBe(true); expect(created.preparatory).toBe(true);
    const id = (created.value as { id: string }).id;
    const part = await append.execute({ taskId: id, content: '# 第一章\n题目' });
    expect(part.ok).toBe(true); expect(part.preparatory).toBe(true);
    const done = await finalize.execute({ taskId: id });
    expect(done.ok).toBe(true); expect(done.preparatory).toBe(true);
    expect(done.assistantAttachment).toMatchObject({ kind: 'file', label: '题目集.html', mimeType: 'text/html;charset=utf-8' });
    expect(await (done.assistantAttachment as { blob: Blob }).blob.text()).toBe('# 第一章\n题目');
  });

  it('LLM 可显式把已有 Markdown 输出转换为 HTML 附件，且保留原始输出', async () => {
    const service = new OutputService(new Files());
    const primitives = new Map(createOutputPrimitives(service).map((p) => [p.name, p]));
    const source = await service.create({ filename: '题目', format: 'markdown', title: '题目集' });
    await service.append(source.id, '# 第一题\n\n| 台次 | 黑方 | 白方 |\n|---:|---|---|\n| 1 | 张三 | 李四 |\n\n正文');
    await service.finalize(source.id);
    const converted = await primitives.get('format_convert')!.execute({ sourceTaskId: source.id, targetFormat: 'html' });
    expect(converted.ok).toBe(true);
    expect(converted.assistantAttachment).toMatchObject({ kind: 'file', label: '题目.html', mimeType: 'text/html;charset=utf-8' });
    expect(await (await service.getFile(source.id)).blob.text()).toBe('# 第一题\n\n| 台次 | 黑方 | 白方 |\n|---:|---|---|\n| 1 | 张三 | 李四 |\n\n正文');
    const html = await (converted.assistantAttachment as { blob: Blob }).blob.text();
    expect(html).toContain('<h1>第一题</h1>');
    expect(html).toContain('<table>');
    expect(html).toContain('<td>张三</td>');
  });
});
