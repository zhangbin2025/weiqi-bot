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
  /** Unicode code point count of the generated file content. */
  characters: number;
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

export { createPrintableHtml } from './MarkdownToHtml';

export interface OutputProgress {
  taskId: string;
  filename: string;
  format: OutputFormat;
  characters: number;
  status: 'writing' | 'completed';
}

export class OutputService {
  private progressListener: ((progress: OutputProgress) => void) | undefined;
  private readonly progressSubscribers = new Set<(progress: OutputProgress) => void>();

  constructor(private readonly files: IFileStorage, private readonly kv?: KvService) {}

  /** 临时 UI 观察者；不持久化，也不参与输出任务或模型上下文。 */
  setProgressListener(listener?: (progress: OutputProgress) => void): void {
    this.progressListener = listener;
  }

  /** 独立订阅输出进度；多个调用方互不覆盖，返回取消订阅函数。 */
  subscribeProgress(listener: (progress: OutputProgress) => void): () => void {
    this.progressSubscribers.add(listener);
    return () => this.progressSubscribers.delete(listener);
  }

  private emitProgress(task: OutputTask): void {
    const progress: OutputProgress = {
      taskId: task.id,
      filename: task.filename,
      format: task.format,
      characters: task.characters ?? 0,
      status: task.status,
    };
    for (const listener of [this.progressListener, ...this.progressSubscribers]) {
      try { listener?.(progress); } catch { /* 纯展示回调不能影响文件生成 */ }
    }
  }

  async initialize(): Promise<void> { await this.files.initialize(); }

  async create(input: { filename: string; format: OutputFormat; title?: string }): Promise<OutputTask> {
    if (!['markdown', 'json', 'csv', 'html'].includes(input.format)) throw new Error('不支持的输出格式');
    const id = this.newId();
    const task: OutputTask = {
      id, filename: safeFilename(input.filename, input.format), format: input.format,
      title: (input.title?.trim() || input.filename).slice(0, 200), status: 'writing',
      chunks: 0, bytes: 0, characters: 0, createdAt: new Date().toISOString(),
    };
    await this.saveTask(task);
    this.emitProgress(task);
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
    task.characters = (task.characters ?? 0) + Array.from(content).length;
    await this.saveTask(task);
    this.emitProgress(task);
    return { chunks: task.chunks, bytes: task.bytes };
  }

  async finalize(id: string): Promise<OutputTask> {
    const task = await this.getTask(id);
    if (task.status === 'completed' && task.filePath) {
      this.emitProgress(task);
      return task;
    }
    if (task.chunks === 0) throw new Error('没有内容，不能完成输出');
    const parts: BlobPart[] = [];
    for (let i = 0; i < task.chunks; i++) parts.push(await this.files.download(this.chunkPath(id, i)));
    const source = await new Blob(parts).text();
    let blob: Blob;
    let filename = task.filename;
    if (task.format === 'json' && task.structured) {
      blob = new Blob([`${source}\n]\n`], { type: 'application/json;charset=utf-8' });
    } else {
      const mime = task.format === 'json' ? 'application/json;charset=utf-8'
        : task.format === 'csv' ? 'text/csv;charset=utf-8'
          : task.format === 'html' ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8';
      blob = new Blob([source], { type: mime });
    }
    const filePath = `outputs/${id}/${filename}`;
    await this.files.upload(filePath, blob);
    task.status = 'completed';
    task.filePath = filePath;
    await this.saveTask(task);
    this.emitProgress(task);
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
