import type { IFileStorage } from '@infrastructure/storage/interfaces/IFileStorage';
import type { KvService } from '@application/skill/kv/KvService';

export type OutputFormat = 'markdown' | 'json' | 'csv' | 'html';
export interface OutputTask {
  id: string;
  filename: string;
  format: OutputFormat;
  title: string;
  status: 'writing' | 'completed';
  chunks: number;
  bytes: number;
  createdAt: string;
  filePath?: string;
  structured?: boolean;
  columns?: string[];
}

const MAX_CHUNK_BYTES = 256 * 1024;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
const SAFE_ID = /^[a-zA-Z0-9_-]{8,80}$/;

function safeFilename(value: string, format: OutputFormat): string {
  const base = value.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+|\.+$/g, '').slice(0, 100) || 'document';
  const extension = format === 'markdown' ? 'md' : format;
  return base.toLowerCase().endsWith(`.${extension}`) ? base : `${base}.${extension}`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function markdownBody(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let inList = false;
  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    const item = /^\s*[-*+]\s+(.+)$/.exec(line);
    if (item) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push(`<li>${escapeHtml(item[1] ?? '')}</li>`);
      continue;
    }
    if (inList) { out.push('</ul>'); inList = false; }
    if (!line.trim()) continue;
    if (heading) {
      const level = heading[1]?.length ?? 1;
      out.push(`<h${level}>${escapeHtml(heading[2] ?? '')}</h${level}>`);
    } else {
      out.push(`<p>${escapeHtml(line)}</p>`);
    }
  }
  if (inList) out.push('</ul>');
  return out.join('\n');
}

export function createPrintableHtml(title: string, content: string, sourceFormat: OutputFormat): string {
  const body = sourceFormat === 'markdown' ? markdownBody(content) : `<pre>${escapeHtml(content)}</pre>`;
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>
@page{size:A4;margin:20mm 18mm 20mm 18mm}
*{box-sizing:border-box}html{font-family:"Noto Sans CJK SC","Microsoft YaHei",Arial,sans-serif;color:#222}
body{margin:0;font-size:11pt;line-height:1.65;overflow-wrap:anywhere}
h1{font-size:22pt;line-height:1.3;margin:0 0 16pt;page-break-after:avoid;break-after:avoid}
h2{font-size:16pt;margin:20pt 0 9pt;page-break-after:avoid;break-after:avoid}
h3,h4,h5,h6{page-break-after:avoid;break-after:avoid}
p{margin:0 0 8pt;orphans:3;widows:3}ul,ol{padding-left:22pt}li{margin:0 0 4pt;break-inside:avoid}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font:10pt/1.5 monospace}
img,table,blockquote{max-width:100%;break-inside:avoid}table{border-collapse:collapse;width:100%;font-size:9.5pt}th,td{border:1px solid #999;padding:5pt;vertical-align:top}
@media screen{body{max-width:210mm;min-height:297mm;margin:24px auto;padding:20mm 18mm;background:#fff;box-shadow:0 2px 18px #0002}}
@media print{html,body{width:auto;min-height:0;margin:0;padding:0;box-shadow:none}a{color:inherit;text-decoration:none}}
</style></head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
}

export class OutputService {
  constructor(private readonly files: IFileStorage, private readonly kv?: KvService) {}

  async initialize(): Promise<void> { await this.files.initialize(); }

  async create(input: { filename: string; format: OutputFormat; title?: string }): Promise<OutputTask> {
    if (!['markdown', 'json', 'csv', 'html'].includes(input.format)) throw new Error('不支持的输出格式');
    const id = this.newId();
    const task: OutputTask = {
      id, filename: safeFilename(input.filename, input.format), format: input.format,
      title: (input.title?.trim() || input.filename).slice(0, 200), status: 'writing',
      chunks: 0, bytes: 0, createdAt: new Date().toISOString(),
    };
    await this.saveTask(task);
    return task;
  }

  async appendData(id: string, value: unknown): Promise<{ chunks: number; bytes: number }> {
    const task = await this.getTask(id);
    let content: string;
    if (task.format === 'json') {
      if (task.chunks === 0) { task.structured = true; await this.saveTask(task); }
      else if (!task.structured) throw new Error('不能混合追加原始 JSON 文本与结构化 JSON 数据');
      content = `${task.chunks === 0 ? '[\n' : ',\n'}${JSON.stringify(value, null, 2)}`;
    } else if (task.format === 'csv') {
      const rows = Array.isArray(value) ? value : [value];
      if (rows.length === 0) throw new Error('CSV 数据批次不能为空');
      const records: Record<string, unknown>[] = rows.map((row) => row && typeof row === 'object' && !Array.isArray(row)
        ? row as Record<string, unknown> : { value: row });
      const incomingColumns = [...new Set(records.flatMap((row) => Object.keys(row)))];
      if (task.chunks === 0) { task.columns = incomingColumns; await this.saveTask(task); }
      const columns = task.columns ?? incomingColumns;
      const unexpected = incomingColumns.filter((column) => !columns.includes(column));
      if (unexpected.length) throw new Error(`CSV 后续批次出现未声明字段：${unexpected.join(', ')}`);
      const cell = (item: unknown): string => `"${String(item ?? '').replace(/"/g, '""')}"`;
      const header = task.chunks === 0 ? `${columns.map(cell).join(',')}\n` : '';
      content = `${header}${records.map((row) => columns.map((key) => cell(row[key])).join(',')).join('\n')}\n`;
    } else if (typeof value === 'string') {
      content = value;
    } else {
      content = `${JSON.stringify(value, null, 2)}\n`;
    }
    return this.append(id, content);
  }

  async append(id: string, content: string): Promise<{ chunks: number; bytes: number }> {
    const task = await this.getTask(id);
    if (task.status !== 'writing') throw new Error('输出任务已完成，不能继续追加');
    const bytes = new TextEncoder().encode(content).byteLength;
    if (bytes === 0) throw new Error('追加内容不能为空');
    if (bytes > MAX_CHUNK_BYTES) throw new Error(`单个分片不能超过 ${MAX_CHUNK_BYTES} 字节`);
    if (task.bytes + bytes > MAX_OUTPUT_BYTES) throw new Error(`输出总量不能超过 ${MAX_OUTPUT_BYTES} 字节`);
    const chunkPath = this.chunkPath(id, task.chunks);
    await this.files.upload(chunkPath, new Blob([content], { type: 'text/plain;charset=utf-8' }));
    task.chunks += 1;
    task.bytes += bytes;
    await this.saveTask(task);
    return { chunks: task.chunks, bytes: task.bytes };
  }

  async finalize(id: string): Promise<OutputTask> {
    const task = await this.getTask(id);
    if (task.status === 'completed' && task.filePath) return task;
    if (task.chunks === 0) throw new Error('没有内容，不能完成输出');
    const parts: BlobPart[] = [];
    for (let i = 0; i < task.chunks; i++) parts.push(await this.files.download(this.chunkPath(id, i)));
    const source = await new Blob(parts).text();
    let blob: Blob;
    let filename = task.filename;
    if (task.format === 'html') {
      blob = new Blob([createPrintableHtml(task.title, source, 'markdown')], { type: 'text/html;charset=utf-8' });
    } else if (task.format === 'json' && task.structured) {
      blob = new Blob([`${source}\n]\n`], { type: 'application/json;charset=utf-8' });
    } else {
      const mime = task.format === 'json' ? 'application/json;charset=utf-8'
        : task.format === 'csv' ? 'text/csv;charset=utf-8' : 'text/markdown;charset=utf-8';
      blob = new Blob([source], { type: mime });
    }
    const filePath = `outputs/${id}/${filename}`;
    await this.files.upload(filePath, blob);
    task.status = 'completed';
    task.filePath = filePath;
    await this.saveTask(task);
    for (let i = 0; i < task.chunks; i++) await this.files.delete(this.chunkPath(id, i));
    return task;
  }

  async getFile(id: string): Promise<{ task: OutputTask; blob: Blob }> {
    const task = await this.getTask(id);
    if (task.status !== 'completed' || !task.filePath) throw new Error('输出文件尚未完成');
    return { task, blob: await this.files.download(task.filePath) };
  }

  private async getTask(id: string): Promise<OutputTask> {
    if (!SAFE_ID.test(id)) throw new Error('输出任务 ID 不合法');
    if (this.kv) {
      const task = await this.kv.readRaw('outputs', id);
      if (task && typeof task === 'object') return task as OutputTask;
    }
    const path = `outputs/${id}/task.json`;
    if (!await this.files.exists(path)) throw new Error('输出任务不存在');
    return JSON.parse(await (await this.files.download(path)).text()) as OutputTask;
  }
  private async saveTask(task: OutputTask): Promise<void> {
    if (this.kv) {
      const result = await this.kv.put('outputs', task.id, task);
      if (!result.ok) throw new Error(result.reason || '输出元数据保存失败');
    }
    await this.files.upload(`outputs/${task.id}/task.json`, new Blob([JSON.stringify(task)], { type: 'application/json' }));
  }
  private chunkPath(id: string, index: number): string { return `outputs/${id}/chunks/${String(index).padStart(6, '0')}`; }
  private newId(): string {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID().replace(/-/g, '');
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 14)}`;
  }
}
