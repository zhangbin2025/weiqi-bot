import type { OperatorSpec } from '@domain/plugin/types';
import type { OutputService, OutputFormat } from './OutputService';
import type { IFileExporter } from '@infrastructure/utils/export/IFileExporter';

function op(name: string, description: string, properties: Record<string, unknown>, required: string[], run: (args: Record<string, unknown>) => Promise<unknown>): OperatorSpec {
  return { name, description, kind: 'io', idempotent: false, inputSchema: { type: 'object', properties, required, additionalProperties: false }, outputSchema: {}, run: async (args) => ({ value: await run(args) }) };
}
const str = { type: 'string' };
export function createOutputWorkflowOperators(service: OutputService, exporter: IFileExporter): OperatorSpec[] {
  return [
    op('output.create', '创建通用输出任务；支持 markdown、json、csv、html（A4 打印）。', { filename: str, format: { type: 'string', enum: ['markdown', 'json', 'csv', 'html'] }, title: str }, ['filename', 'format'], async (a) => service.create({ filename: String(a['filename']), format: a['format'] as OutputFormat, ...(typeof a['title'] === 'string' ? { title: a['title'] } : {}) })),
    op('output.append', '将文本或结构化数据追加为输出任务的下一个分片，立即持久化；JSON 自动序列化，CSV 自动按对象字段生成表头。', { taskId: str, content: str, value: {} }, ['taskId'], async (a) => { if (typeof a['content'] === 'string') return service.append(String(a['taskId']), a['content']); if ('value' in a) return service.appendData(String(a['taskId']), a['value']); throw new Error('必须提供 content 或 value'); }),
    op('output.finalize', '完成输出任务、组装文件并通过宿主导出器交付给用户。', { taskId: str }, ['taskId'], async (a) => { const task = await service.finalize(String(a['taskId'])); const { blob } = await service.getFile(task.id); const result = await exporter.exportBlob(blob, task.filename, { mimeType: blob.type, title: task.title }); if (!result.success) throw new Error(result.error || '文件交付失败'); return task; }),
  ];
}
