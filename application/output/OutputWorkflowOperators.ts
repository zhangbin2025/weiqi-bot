import type { OperatorSpec } from '@domain/plugin/types';
import type { OutputService, OutputFormat } from './OutputService';
import { FormatConversionService } from './FormatConversionService';

function op(name: string, description: string, properties: Record<string, unknown>, required: string[], run: (args: Record<string, unknown>) => Promise<unknown>): OperatorSpec {
  return { name, description, kind: 'io', idempotent: false, inputSchema: { type: 'object', properties, required, additionalProperties: false }, outputSchema: {}, run: async (args) => ({ value: await run(args) }) };
}
const str = { type: 'string' };
export function createOutputWorkflowOperators(service: OutputService): OperatorSpec[] {
  const converter = new FormatConversionService(service);
  return [
    op('output.create', '创建通用输出任务；支持 markdown、json、csv、html，按指定格式原样保存。', { filename: str, format: { type: 'string', enum: ['markdown', 'json', 'csv', 'html'] }, title: str }, ['filename', 'format'], async (a) => service.create({ filename: String(a['filename']), format: a['format'] as OutputFormat, ...(typeof a['title'] === 'string' ? { title: a['title'] } : {}) })),
    op('output.append', '将文本或结构化数据追加为输出任务的下一个分片，立即持久化；JSON 自动序列化，CSV 自动按对象字段生成表头。', { taskId: str, content: str, value: {} }, ['taskId'], async (a) => { if (typeof a['content'] === 'string') return service.append(String(a['taskId']), a['content']); if ('value' in a) return service.appendData(String(a['taskId']), a['value']); throw new Error('必须提供 content 或 value'); }),
    op('output.finalize', '完成输出任务并组装文件；不自动下载。', { taskId: str }, ['taskId'], async (a) => service.finalize(String(a['taskId']))),
    op('format.markdownToHtml', '显式将已完成的 Markdown 输出确定性转换为 A4 打印 HTML，不重新生成内容。', { sourceTaskId: str, filename: str, title: str }, ['sourceTaskId'], async (a) => converter.convert({ sourceTaskId: String(a['sourceTaskId']), targetFormat: 'html', ...(typeof a['filename'] === 'string' ? { filename: a['filename'] } : {}), ...(typeof a['title'] === 'string' ? { title: a['title'] } : {}) })),
  ];
}
