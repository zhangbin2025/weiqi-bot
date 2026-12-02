import type { SkillPrimitive } from '@application/skill/SkillTypes';
import type { OutputFormat, OutputService } from './OutputService';
import { FormatConversionService } from './FormatConversionService';

const definitions = [
  { name: 'output_create', description: '创建一个长内容输出任务。先选择 markdown、json、csv 或 html（原样保存 HTML 源码，不做格式转换）。返回 taskId。随后分段调用 output_append，最后调用 output_finalize。每次只追加一个不超过 256KB 的内容分片。', parameters: { type: 'object', properties: { filename: { type: 'string' }, format: { type: 'string', enum: ['markdown', 'json', 'csv', 'html'] }, title: { type: 'string' } }, required: ['filename', 'format'], additionalProperties: false } },
  { name: 'output_append', description: '向未完成的输出任务追加一个有序文本分片。分片会立即持久化；该操作是内容写入，不代表新的自主决策。', parameters: { type: 'object', properties: { taskId: { type: 'string' }, content: { type: 'string' } }, required: ['taskId', 'content'], additionalProperties: false } },
  { name: 'output_finalize', description: '完成输出任务并组装文件。必须在所有内容分片写入后调用。文件将作为助手消息附件展示；Markdown 文件支持预览，所有文件均可下载。不会自动下载或转换格式。', parameters: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'], additionalProperties: false } },
] as const;

export function createOutputPrimitives(service: OutputService): SkillPrimitive[] {
  const converter = new FormatConversionService(service);
  const convertDefinition = { name: 'format_convert', description: '显式调用宿主格式转换。当前支持将已完成的 Markdown 输出任务转换为 A4 打印 HTML，使用 GFM Markdown 解析（含表格、任务列表、删除线和自动链接）；不会重新生成内容或执行 Markdown 内嵌 HTML。转换结果创建为新的输出任务文件并作为附件交付。', parameters: { type: 'object', properties: { sourceTaskId: { type: 'string' }, targetFormat: { type: 'string', enum: ['html'] }, filename: { type: 'string' }, title: { type: 'string' } }, required: ['sourceTaskId', 'targetFormat'], additionalProperties: false } } as const;
  const base: SkillPrimitive[] = definitions.map((definition): SkillPrimitive => ({
    name: definition.name,
    definition: { name: definition.name, description: definition.description, parameters: definition.parameters },
    idempotent: definition.name !== 'output_append',
    outputSchema: {},
    kind: 'io',
    execute: async (args: Record<string, unknown>) => {
      try {
        if (definition.name === 'output_create') {
          const task = await service.create({ filename: String(args['filename'] ?? ''), format: args['format'] as OutputFormat, ...(typeof args['title'] === 'string' ? { title: args['title'] } : {}) });
          return { ok: true, observation: `输出任务已创建：${task.id}，格式 ${task.format}。`, detail: `创建输出 ${task.filename}`, preparatory: true, value: task };
        }
        const taskId = String(args['taskId'] ?? '');
        if (definition.name === 'output_append') {
          const result = await service.append(taskId, String(args['content'] ?? ''));
          return { ok: true, observation: `分片已持久化，当前共 ${result.chunks} 片、${result.bytes} 字节。`, detail: `保存输出分片 ${result.chunks}`, preparatory: true, value: result };
        }
        const task = await service.finalize(taskId);
        const { blob } = await service.getFile(taskId);
        return { ok: true, observation: `文件已生成：${task.filename}（输出任务 ID：${task.id}）。已作为助手消息附件交付，Markdown 可预览，用户可下载。`, detail: `生成文件 ${task.filename}`, preparatory: true, value: task, assistantAttachment: { kind: 'file', blob, mimeType: blob.type || 'application/octet-stream', label: task.filename, outputTaskId: task.id, characters: task.characters } };
      } catch (error) {
        return { ok: false, observation: error instanceof Error ? error.message : '输出操作失败', detail: '输出操作失败' };
      }
    },
  }));
  const convert: SkillPrimitive = { name: convertDefinition.name, definition: { name: convertDefinition.name, description: convertDefinition.description, parameters: convertDefinition.parameters }, idempotent: false, outputSchema: {}, kind: 'io', execute: async (args) => { try { const result = await converter.convert({ sourceTaskId: String(args['sourceTaskId'] ?? ''), targetFormat: 'html', ...(typeof args['filename'] === 'string' ? { filename: args['filename'] } : {}), ...(typeof args['title'] === 'string' ? { title: args['title'] } : {}) }); const { task, blob } = await service.getFile(result.taskId); return { ok: true, observation: `已确定性转换为 ${result.filename}，内容与原 Markdown 一致；文件已作为助手消息附件交付。`, detail: `格式转换 ${result.filename}`, preparatory: true, value: result, assistantAttachment: { kind: 'file', blob, mimeType: blob.type || 'text/html;charset=utf-8', label: result.filename, outputTaskId: result.taskId, characters: task.characters } }; } catch (error) { return { ok: false, observation: error instanceof Error ? error.message : '格式转换失败', detail: '格式转换失败' }; } } };
  return [...base, convert];
}
