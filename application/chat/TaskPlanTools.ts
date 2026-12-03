import type { ChatHistoryManager } from '../assistant/ChatHistoryManager';
import type { ModelToolDefinition } from '../model/IModelGateway';
import type { ToolKit, ToolOutcome } from './ToolLoop';

const TASK_PLAN_SAVE_TOOL: ModelToolDefinition = {
  name: 'task_plan_save',
  description: '开始一件新的工作。系统只有一个全局当前任务；保存新任务会立即替换旧任务并停止旧任务。当前任务的补充或继续不要重复调用。新任务保存后立即可以执行，无需用户确认。',
  parameters: {
    type: 'object', additionalProperties: false,
    properties: {
      title: { type: 'string', maxLength: 120, description: '简短任务标题' },
      objective: { type: 'string', maxLength: 2000, description: '用户最终希望达成的目标' },
      analysis: { type: 'string', maxLength: 4000, description: '关键判断、约束和方案说明' },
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
  description: '更新当前任务中某一步的真实执行状态。完成或失败一个步骤后调用；全部步骤完成后任务自动标记为完成。',
  parameters: {
    type: 'object', additionalProperties: false,
    properties: {
      stepId: { type: 'string' },
      status: { type: 'string', enum: ['pending', 'in_progress', 'completed', 'failed'] },
      result: { type: 'string', description: '该步骤的实际执行结果或失败原因' },
    },
    required: ['stepId', 'status'],
  },
};

function parseArgs(argsJson: string): Record<string, unknown> {
  const value: unknown = JSON.parse(argsJson);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('工具参数必须是 JSON 对象');
  return value as Record<string, unknown>;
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
        observation: `新任务已成为唯一当前任务：${plan.title}（${plan.id}），共 ${plan.steps.length} 步。此前任务已停止，不得继续执行。步骤 ID：\n${plan.steps.map((step, index) => `${index + 1}. stepId=\`${step.id}\`：${step.description}`).join('\n')}\n任务状态为 running，可以立即开始执行，无需用户确认。`,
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
