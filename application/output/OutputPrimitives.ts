import type { SkillPrimitive } from '@application/skill/SkillTypes';
import type { OutputFormat, OutputService } from './OutputService';
import type { IFileExporter } from '@infrastructure/utils/export/IFileExporter';

const definitions = [
  { name: 'output_create', description: '创建一个长内容输出任务。先选择 markdown、json、csv 或 html（html 会生成适配 A4 纸张的打印文档）。返回 taskId。随后分段调用 output_append，最后调用 output_finalize。每次只追加一个不超过 256KB 的内容分片。', parameters: { type: 'object', properties: { filename: { type: 'string' }, format: { type: 'string', enum: ['markdown', 'json', 'csv', 'html'] }, title: { type: 'string' } }, required: ['filename', 'format'], additionalProperties: false } },
  { name: 'output_append', description: '向未完成的输出任务追加一个有序文本分片。分片会立即持久化；该操作是内容写入，不代表新的自主决策。', parameters: { type: 'object', properties: { taskId: { type: 'string' }, content: { type: 'string' } }, required: ['taskId', 'content'], additionalProperties: false } },
  { name: 'output_finalize', description: '完成输出任务，校验并组装文件。必须在所有内容分片写入后调用。完成后由宿主文件导出器交付给用户。', parameters: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'], additionalProperties: false } },
] as const;

export function createOutputPrimitives(service: OutputService, exporter: IFileExporter): SkillPrimitive[] {
  return definitions.map((definition) => ({
    name: definition.name,
    definition: { name: definition.name, description: definition.description, parameters: definition.parameters },
    idempotent: definition.name !== 'output_append',
    outputSchema: {},
    kind: 'io',
    execute: async (args) => {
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
        const exported = await exporter.exportBlob(blob, task.filename, { mimeType: blob.type, title: task.title });
        if (!exported.success) throw new Error(exported.error || '文件下载失败');
        return { ok: true, observation: `文件已生成并已交付：${task.filename}。`, detail: `完成并交付 ${task.filename}`, preparatory: true, value: task };
      } catch (error) {
        return { ok: false, observation: error instanceof Error ? error.message : '输出操作失败', detail: '输出操作失败' };
      }
    },
  }));
}
