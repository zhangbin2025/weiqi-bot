import { getToolPromptSurface } from '@application/prompt/ToolPromptBundles';
import type { ChatHistoryManager } from '../assistant/ChatHistoryManager';
import type { ModelToolDefinition } from '../model/IModelGateway';
import { attachmentsToModelParts, type ChatAttachment } from './ChatAttachment';
import { CONTEXT_LIMITS } from './ConversationPrompt';
import type { ToolKit, ToolOutcome } from './ToolLoop';

const TASK_PLAN_SAVE_TOOL: ModelToolDefinition = {
  name: 'task_plan_save',
  get description() { return getToolPromptSurface('tool.task_plan_save', 'model').description; },
  parameters: {
    type: 'object', additionalProperties: false,
    properties: {
      title: { type: 'string', maxLength: 120, get description() { return getToolPromptSurface('tool.task_plan_save', 'model').parameters['title']; } },
      objective: { type: 'string', maxLength: 2000, get description() { return getToolPromptSurface('tool.task_plan_save', 'model').parameters['objective']; } },
      analysis: { type: 'string', maxLength: 4000, get description() { return getToolPromptSurface('tool.task_plan_save', 'model').parameters['analysis']; } },
      steps: {
        type: 'array', minItems: 1, maxItems: 50,
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            id: { type: 'string' },
            description: { type: 'string', maxLength: 1000 },
            files: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 300 } },
          },
          required: ['description'],
        },
      },
      verification: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 500 } },
    },
    required: ['title', 'objective', 'steps'],
  },
};

const TASK_PLAN_STEP_UPDATE_TOOL: ModelToolDefinition = {
  name: 'task_plan_step_update',
  get description() { return getToolPromptSurface('tool.task_plan_step_update', 'model').description; },
  parameters: {
    type: 'object', additionalProperties: false,
    properties: {
      stepId: { type: 'string' },
      status: { type: 'string', enum: ['pending', 'in_progress', 'completed', 'failed'] },
      result: { type: 'string', get description() { return getToolPromptSurface('tool.task_plan_step_update', 'model').parameters['result']; } },
    },
    required: ['stepId', 'status'],
  },
};


const TASK_RESOURCE_READ_TOOL: ModelToolDefinition = {
  name: 'task_resource_read',
  get description() { return getToolPromptSurface('tool.task_resource_read', 'model').description; },
  parameters: {
    type: 'object', additionalProperties: false,
    properties: {
      taskId: { type: 'string', get description() { return getToolPromptSurface('tool.task_resource_read', 'model').parameters['taskId']; } },
      mode: { type: 'string', enum: ['info', 'slice'], get description() { return getToolPromptSurface('tool.task_resource_read', 'model').parameters['mode']; } },
      offset: { type: 'integer', minimum: 0, get description() { return getToolPromptSurface('tool.task_resource_read', 'model').parameters['offset']; } },
    },
    required: ['taskId', 'mode'],
  },
};

function parseArgs(argsJson: string): Record<string, unknown> {
  const value: unknown = JSON.parse(argsJson);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('工具参数必须是 JSON 对象');
  return value as Record<string, unknown>;
}


export async function createTaskResourceToolKit(history: ChatHistoryManager, sessionId?: string): Promise<ToolKit> {
  const getSessionTaskIds = (history as unknown as {
    getSessionTaskIds?: (id: string) => Promise<string[]>;
  }).getSessionTaskIds;
  if (!sessionId || typeof getSessionTaskIds !== 'function'
    || !(await getSessionTaskIds.call(history, sessionId)).length) return { tools: [], executors: {} };

  // 同一轮读取共享一份快照，分页期间档案不会因重新读取而发生偏移。
  const resources = new Map<string, { document: string; parts: ReturnType<typeof attachmentsToModelParts> }>();
  return {
    tools: [TASK_RESOURCE_READ_TOOL],
    executors: {
      task_resource_read: async (argsJson): Promise<ToolOutcome> => {
        const args = parseArgs(argsJson);
        if (typeof args['taskId'] !== 'string' || !['info', 'slice'].includes(String(args['mode']))) {
          throw new Error('taskId 或 mode 参数无效');
        }
        const taskId = args['taskId'];
        const boundIds = await getSessionTaskIds.call(history, sessionId);
        if (!boundIds.includes(taskId)) {
          return { observation: '该任务未附加到当前会话，无法读取。', ok: false, detail: '任务未绑定当前会话', preparatory: true };
        }

        let resource = resources.get(taskId);
        if (!resource) {
          const record = await history.getTaskResource(taskId);
          if (!record) return { observation: '任务档案不存在。', ok: false, detail: '任务不存在', preparatory: true };
          const resourceMessages = await Promise.all(record.messages.map(async (message) => ({
            role: message.role,
            content: message.content,
            attachments: await Promise.all((message.attachments ?? []).map(async (entry) => {
              const meta = entry as {
                label?: string; kind?: string; mimeType?: string;
                outputTaskId?: string; text?: string; blob?: Blob;
              };
              let text = meta.text;
              if (!text && meta.kind === 'file' && meta.blob
                && (meta.mimeType?.startsWith('text/')
                  || ['application/json', 'application/xml', 'application/yaml', 'application/javascript'].includes(meta.mimeType ?? ''))) {
                text = await meta.blob.text();
              }
              return {
                label: meta.label, kind: meta.kind, mimeType: meta.mimeType,
                outputTaskId: meta.outputTaskId, text,
              };
            })),
          })));
          const attachmentParts = record.messages.flatMap((message) => (message.attachments ?? [])
            .filter((entry): entry is ChatAttachment => {
              const item = entry as ChatAttachment;
              if (item.kind === 'pdf-images') return 'pages' in item;
              if (item.kind === 'file') return 'blob' in item;
              return (item.kind === 'image' || item.kind === 'pdf-native') && 'dataUri' in item;
            })
            .filter((item) => ['image', 'pdf-images', 'pdf-native', 'file'].includes(item.kind)));
          resource = {
            document: JSON.stringify({
              task: record.taskPlan,
              executionTrace: record.taskExecutionTrace,
              originalSession: resourceMessages,
            }, null, 2),
            parts: attachmentsToModelParts(attachmentParts),
          };
          resources.set(taskId, resource);
        }

        const document = resource.document;
        if (args['mode'] === 'info') {
          const prefix = '任务档案 ' + taskId + '：' + document.length
            + ' 字符。包含完整计划、步骤结果、执行记录、原会话消息和附件。';
          if (prefix.length + document.length + 2 <= CONTEXT_LIMITS.maxCharsPerMessage) {
            return {
              observation: prefix + '\n\n' + document,
              ...(resource.parts.length ? { parts: resource.parts } : {}),
              ok: true, detail: '读取完整任务档案', preparatory: true,
            };
          }
          return {
            observation: prefix + ' 文档过长，请用 task_resource_read(mode="slice", offset=0) 开始读取，按每段给出的 offset 连续读到末尾。',
            ...(resource.parts.length ? { parts: resource.parts } : {}),
            ok: true, detail: '查看任务档案长度：' + document.length, preparatory: true,
          };
        }

        const offset = args['offset'] === undefined ? 0 : args['offset'];
        if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) {
          throw new Error('offset 必须是非负整数');
        }
        const start = Math.min(offset, document.length);
        const header = '任务档案 ' + taskId + ' | 字符 ' + start + '/' + document.length + '\n';
        const footer = (end: number) => end < document.length
          ? '\n[本段范围 [' + start + ', ' + end + ')；未到末尾，下一次 offset=' + end + ']'
          : '\n[本段范围 [' + start + ', ' + end + ')；已到档案末尾]';
        let length = Math.max(0, CONTEXT_LIMITS.maxCharsPerMessage - header.length - footer(start).length);
        let body = document.slice(start, start + length);
        for (let i = 0; i < 8; i++) {
          const end = start + body.length;
          const allowed = Math.max(0, CONTEXT_LIMITS.maxCharsPerMessage - header.length - footer(end).length);
          if (body.length <= allowed) break;
          body = body.slice(0, allowed);
        }
        const end = start + body.length;
        return {
          observation: header + body + footer(end),
          ok: true, detail: '读取任务档案字符 ' + start + '-' + end + '/' + document.length,
          preparatory: true,
        };
      },
    },
  };
}

export function createTaskPlanToolKit(history: ChatHistoryManager, sessionId?: string): ToolKit {
  const tools = [TASK_PLAN_SAVE_TOOL, TASK_PLAN_STEP_UPDATE_TOOL];
  const executors: ToolKit['executors'] = {
    task_plan_save: async (argsJson): Promise<ToolOutcome> => {
      const args = parseArgs(argsJson);
      if (typeof args['title'] !== 'string' || typeof args['objective'] !== 'string' || !Array.isArray(args['steps'])) {
        throw new Error('任务计划缺少 title、objective 或 steps');
      }
      const steps = args['steps'].map((item, index) => {
        if (!item || typeof item !== 'object' || typeof (item as Record<string, unknown>)['description'] !== 'string') {
          throw new Error(`第 ${index + 1} 个步骤缺少 description`);
        }
        const step = item as Record<string, unknown>;
        return {
          ...(typeof step['id'] === 'string' ? { id: step['id'] } : {}),
          description: step['description'] as string,
          ...(Array.isArray(step['files']) ? { files: step['files'].filter((file): file is string => typeof file === 'string') } : {}),
        };
      });
      const plan = await history.saveTaskPlan({
        title: args['title'],
        objective: args['objective'],
        ...(typeof args['analysis'] === 'string' ? { analysis: args['analysis'] } : {}),
        steps,
        ...(Array.isArray(args['verification']) ? { verification: args['verification'].filter((v): v is string => typeof v === 'string') } : {}),
      }, sessionId);
      return {
        observation: `新任务已创建并开始执行：${plan.title}（${plan.id}），共 ${plan.steps.length} 步。此前正在执行的任务已转为未完成状态并保留记录。步骤 ID：\n${plan.steps.map((step, index) => `${index + 1}. stepId=\`${step.id}\`：${step.description}`).join('\n')}\n任务状态为 running。请按照用户当前授权的目标继续执行。`,
        ok: true,
        detail: `创建并切换当前任务 ${plan.title}`,
      };
    },
    task_plan_step_update: async (argsJson): Promise<ToolOutcome> => {
      const args = parseArgs(argsJson);
      if (typeof args['stepId'] !== 'string' || !['pending', 'in_progress', 'completed', 'failed'].includes(String(args['status']))) {
        throw new Error('stepId 或 status 参数无效');
      }
      const plan = await history.updateCurrentTaskPlanStep(
        args['stepId'],
        args['status'] as 'pending' | 'in_progress' | 'completed' | 'failed',
        typeof args['result'] === 'string' ? args['result'] : undefined,
        sessionId,
      );
      if (!plan) throw new Error('当前没有可更新的运行中任务');
      return {
        observation: `步骤 ${args['stepId']} 已更新为 ${args['status']}。当前计划状态：${plan.status}。`,
        ok: true,
        detail: `更新计划步骤 ${args['stepId']}：${args['status']}`,
      };
    },
  };
  return { tools, executors };
}
