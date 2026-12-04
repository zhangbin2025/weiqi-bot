import type { OperatorSpec } from '@domain/plugin/types';
import { getToolPromptSurface } from '@application/prompt/ToolPromptBundles';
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
const str = (id: string, key: string) => ({ type: 'string', get description() { return getToolPromptSurface(id, 'workflow').parameters[key]; } });
export function createOutputWorkflowOperators(service: OutputService): OperatorSpec[] {
  const converter = new FormatConversionService(service);
  return [
    op('output.create', () => getToolPromptSurface('tool.output_operator_create', 'workflow').description, { filename: str('tool.output_operator_create', 'filename'), format: { type: 'string', enum: ['markdown', 'json', 'csv', 'html'], get description() { return getToolPromptSurface('tool.output_operator_create', 'workflow').parameters['format']; } }, title: str('tool.output_operator_create', 'title') }, ['filename', 'format'], async (a) => service.create({ filename: String(a['filename']), format: a['format'] as OutputFormat, ...(typeof a['title'] === 'string' ? { title: a['title'] } : {}) })),
    op('output.append', () => getToolPromptSurface('tool.output_operator_append', 'workflow').description, { taskId: str('tool.output_operator_append', 'taskId'), content: str('tool.output_operator_append', 'content'), value: { get description() { return getToolPromptSurface('tool.output_operator_append', 'workflow').parameters['value']; } } }, ['taskId'], async (a) => { if (typeof a['content'] === 'string') return service.append(String(a['taskId']), a['content']); if ('value' in a) return service.appendData(String(a['taskId']), a['value']); throw new Error('必须提供 content 或 value'); }),
    op('output.finalize', () => getToolPromptSurface('tool.output_operator_finalize', 'workflow').description, { taskId: str('tool.output_operator_finalize', 'taskId') }, ['taskId'], async (a) => service.finalize(String(a['taskId']))),
    op('format.markdownToHtml', () => getToolPromptSurface('tool.output_operator_markdown_to_html', 'workflow').description, { sourceTaskId: str('tool.output_operator_markdown_to_html', 'sourceTaskId'), filename: str('tool.output_operator_markdown_to_html', 'filename'), title: str('tool.output_operator_markdown_to_html', 'title') }, ['sourceTaskId'], async (a) => converter.convert({ sourceTaskId: String(a['sourceTaskId']), targetFormat: 'html', ...(typeof a['filename'] === 'string' ? { filename: a['filename'] } : {}), ...(typeof a['title'] === 'string' ? { title: a['title'] } : {}) })),
  ];
}
