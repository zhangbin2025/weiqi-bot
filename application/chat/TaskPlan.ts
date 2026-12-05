import { getActivePromptManager } from '../prompt/PromptManager';

/** 用户任务记录；同一时刻最多一个任务处于 running。 */
export type TaskPlanStatus = 'pending' | 'running' | 'completed' | 'failed';
export type TaskStepStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

export interface TaskPlanStep {
  id: string;
  description: string;
  files?: string[];
  status: TaskStepStatus;
  result?: string;
}

export interface TaskPlan {
  id: string;
  /** 创建任务时所在的会话；用于同一会话中断后恢复，避免跨会话误绑定全局任务。 */
  sessionId?: string;
  version: number;
  title: string;
  objective: string;
  analysis: string;
  steps: TaskPlanStep[];
  verification: string[];
  status: TaskPlanStatus;
  createdAt: number;
  updatedAt: number;
}

export interface TaskExecutionEvent {
  id: string;
  planId: string;
  timestamp: number;
  toolName: string;
  success: boolean;
  detail: string;
}

export interface TaskPlanDraft {
  title: string;
  objective: string;
  analysis?: string;
  steps: Array<{ id?: string; description: string; files?: string[] }>;
  verification?: string[];
}

export function isResumableTaskPlan(plan: TaskPlan | null | undefined): plan is TaskPlan {
  return Boolean(plan && (plan.status === 'pending' || plan.status === 'running' || plan.status === 'failed'));
}

/** 当前会话附加的任务资源目录；完整内容由 task_resource_read 分段读取。 */
export function buildTaskResourcesContext(plans: readonly TaskPlan[]): string {
  if (!plans.length) return '';
  const tasks = plans.map((plan, index) =>
    `${index + 1}. ${plan.title}（${plan.status}）
任务 ID：${plan.id}
目标：${plan.objective}`,
  ).join('\n\n');
  return getActivePromptManager().render('task.session.resources', { tasks });
}
