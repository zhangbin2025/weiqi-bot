import type { TaskPlan } from './TaskPlan';
import { isResumableTaskPlan } from './TaskPlan';
import type { ToolExecutor, ToolOutcome } from './ToolLoop';

export interface TaskExecutionEventInput {
  planId: string;
  toolName: string;
  success: boolean;
  detail: string;
}

export interface TaskExecutionGuardDeps {
  executors: Record<string, ToolExecutor>;
  readCurrentTaskPlan(): Promise<TaskPlan | null>;
  initialTaskId: string | null;
  observedTaskId: string | null;
  appendTaskExecutionEvent?: (event: TaskExecutionEventInput) => Promise<void>;
}

export interface TaskExecutionGuard {
  executors: Record<string, ToolExecutor>;
  onToolResult: (name: string, argumentsJson: string, outcome: ToolOutcome) => Promise<void>;
  isTaskReplaced(): Promise<boolean>;
}

/**
 * 保护单轮工具执行的任务身份：
 * - 每次工具调用前重新读取任务，拒绝已被替换或已停止的任务操作；
 * - 本轮创建任务后立即绑定新任务，并阻止重复创建；
 * - 工具结果仍记录到本轮绑定的任务；
 * - 工具循环结束后再次校验任务身份。
 */
export function createTaskExecutionGuard(deps: TaskExecutionGuardDeps): TaskExecutionGuard {
  let turnTaskId = deps.initialTaskId;
  let taskCreatedThisTurn = false;

  const executors: Record<string, ToolExecutor> = {};
  for (const [name, execute] of Object.entries(deps.executors)) {
    executors[name] = async (argsJson) => {
      const current = await deps.readCurrentTaskPlan();
      if (turnTaskId && current?.id !== turnTaskId) {
        return { observation: '当前任务已被新任务替换，本次旧任务工具调用已停止。', ok: false, detail: '任务已被替换' };
      }
      if (!turnTaskId && (current?.id ?? null) !== deps.observedTaskId && current && isResumableTaskPlan(current)
        && ['task_plan_step_update'].includes(name)) {
        return { observation: '本轮执行期间已有新任务启动，旧请求的后续工具调用已停止。', ok: false, detail: '执行期间出现新任务' };
      }
      if (turnTaskId && current?.id === turnTaskId && current.status !== 'running'
        && ['task_plan_step_update'].includes(name)) {
        return { observation: `当前任务状态为 ${current.status}，本轮执行已停止。`, ok: false, detail: '当前任务不再运行' };
      }
      if (name === 'task_plan_save' && taskCreatedThisTurn) {
        return { observation: '本轮已经创建了新任务，不要重复创建；请继续执行当前任务或汇报结果。', ok: false, detail: '本轮重复创建任务已拦截' };
      }
      if (name === 'task_plan_step_update' && (!turnTaskId || current?.id !== turnTaskId || current.status !== 'running')) {
        return { observation: '当前没有与本轮匹配的运行中任务，步骤更新已拒绝。', ok: false, detail: '没有匹配的当前任务' };
      }
      const outcome = await execute(argsJson);
      if (name === 'task_plan_save' && outcome.ok) {
        const created = await deps.readCurrentTaskPlan();
        turnTaskId = created?.id ?? null;
        taskCreatedThisTurn = true;
      }
      return outcome;
    };
  }

  return {
    executors,
    onToolResult: async (name, _argumentsJson, outcome) => {
      if (!turnTaskId || !deps.appendTaskExecutionEvent) return;
      await deps.appendTaskExecutionEvent({
        planId: turnTaskId,
        toolName: name,
        success: outcome.ok,
        detail: outcome.detail,
      });
    },
    isTaskReplaced: async () => {
      const latestTask = await deps.readCurrentTaskPlan();
      return turnTaskId
        ? latestTask?.id !== turnTaskId
        : (latestTask?.id ?? null) !== deps.observedTaskId;
    },
  };
}
