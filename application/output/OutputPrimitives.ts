import { getToolPromptSurface } from '@application/prompt/ToolPromptBundles';
import type { SkillPrimitive } from '@application/skill/SkillTypes';
import type { OutputFormat, OutputService } from './OutputService';
import { FormatConversionService } from './FormatConversionService';

const definitions = [
  { name: 'output_create', get description() { return getToolPromptSurface('tool.output_create', 'workflow').description; }, parameters: { type: 'object', properties: { filename: { type: 'string', get description() { return getToolPromptSurface('tool.output_create', 'workflow').parameters['filename']; } }, format: { type: 'string', enum: ['markdown', 'json', 'csv', 'html'], get description() { return getToolPromptSurface('tool.output_create', 'workflow').parameters['format']; } }, title: { type: 'string', get description() { return getToolPromptSurface('tool.output_create', 'workflow').parameters['title']; } } }, required: ['filename', 'format'], additionalProperties: false } },
  { name: 'output_append', get description() { return getToolPromptSurface('tool.output_append', 'workflow').description; }, parameters: { type: 'object', properties: { taskId: { type: 'string', get description() { return getToolPromptSurface('tool.output_append', 'workflow').parameters['taskId']; } }, content: { type: 'string', get description() { return getToolPromptSurface('tool.output_append', 'workflow').parameters['content']; } } }, required: ['taskId', 'content'], additionalProperties: false } },
  { name: 'output_finalize', get description() { return getToolPromptSurface('tool.output_finalize', 'workflow').description; }, parameters: { type: 'object', properties: { taskId: { type: 'string', get description() { return getToolPromptSurface('tool.output_finalize', 'workflow').parameters['taskId']; } } }, required: ['taskId'], additionalProperties: false } },
] as const;

export function createOutputPrimitives(service: OutputService): SkillPrimitive[] {
  const converter = new FormatConversionService(service);
  const convertDefinition = { name: 'format_convert', get description() { return getToolPromptSurface('tool.format_convert', 'workflow').description; }, parameters: { type: 'object', properties: { sourceTaskId: { type: 'string', get description() { return getToolPromptSurface('tool.format_convert', 'workflow').parameters['sourceTaskId']; } }, targetFormat: { type: 'string', enum: ['html'], get description() { return getToolPromptSurface('tool.format_convert', 'workflow').parameters['targetFormat']; } }, filename: { type: 'string', get description() { return getToolPromptSurface('tool.format_convert', 'workflow').parameters['filename']; } }, title: { type: 'string', get description() { return getToolPromptSurface('tool.format_convert', 'workflow').parameters['title']; } } }, required: ['sourceTaskId', 'targetFormat'], additionalProperties: false } } as const;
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
