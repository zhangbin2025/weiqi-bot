import type { OperatorSpec } from '@domain/plugin/types';
import { getPromptText } from '@application/prompt/PromptManager';
import type { OutputService, OutputFormat } from './OutputService';
import { FormatConversionService } from './FormatConversionService';

function op(name: string, description: string | (() => string), properties: Record<string, unknown>, required: string[], run: (args: Record<string, unknown>) => Promise<unknown>): OperatorSpec {
  return {
    name,
    get description() { return typeof description === 'function' ? description() : description; },
    kind: 'io', idempotent: false,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    outputSchema: {}, run: async (args) => ({ value: await run(args) }),
  };
}
const str = { type: 'string' };
export function createOutputWorkflowOperators(service: OutputService): OperatorSpec[] {
  const converter = new FormatConversionService(service);
  return [
    op('output.create', () => getPromptText('workflow.output.create.description'), { filename: str, format: { type: 'string', enum: ['markdown', 'json', 'csv', 'html'] }, title: str }, ['filename', 'format'], async (a) => service.create({ filename: String(a['filename']), format: a['format'] as OutputFormat, ...(typeof a['title'] === 'string' ? { title: a['title'] } : {}) })),
    op('output.append', () => getPromptText('workflow.output.append.description'), { taskId: str, content: str, value: {} }, ['taskId'], async (a) => { if (typeof a['content'] === 'string') return service.append(String(a['taskId']), a['content']); if ('value' in a) return service.appendData(String(a['taskId']), a['value']); throw new Error('必须提供 content 或 value'); }),
    op('output.finalize', () => getPromptText('workflow.output.finalize.description'), { taskId: str }, ['taskId'], async (a) => service.finalize(String(a['taskId']))),
    op('format.markdownToHtml', () => getPromptText('workflow.output.markdown-to-html.description'), { sourceTaskId: str, filename: str, title: str }, ['sourceTaskId'], async (a) => converter.convert({ sourceTaskId: String(a['sourceTaskId']), targetFormat: 'html', ...(typeof a['filename'] === 'string' ? { filename: a['filename'] } : {}), ...(typeof a['title'] === 'string' ? { title: a['title'] } : {}) })),
  ];
}
