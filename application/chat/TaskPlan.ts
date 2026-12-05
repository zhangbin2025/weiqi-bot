import { getActivePromptManager, getPromptText } from '../prompt/PromptManager';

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

/** 当前会话附加的任务资源摘要；完整执行上下文只为当前执行任务单独注入。 */
export function buildTaskResourcesContext(plans: readonly TaskPlan[]): string {
  if (!plans.length) return '';
  const tasks = plans.map((plan, index) => {
    const completed = plan.steps.filter((step) => step.status === 'completed').length;
    return `${index + 1}. ${plan.title}（${plan.status}，${completed}/${plan.steps.length} 步完成）\n目标：${plan.objective}\n步骤：${plan.steps.map((step, stepIndex) => `${stepIndex + 1}. [${step.status}] ${step.description}`).join('；')}`;
  }).join('\n\n');
  return getActivePromptManager().render('task.session.resources', { tasks });
}

export function buildTaskExecutionContext(
  plan: TaskPlan,
  events: readonly TaskExecutionEvent[],
): string {
  const steps = plan.steps.map((step, index) =>
    `${index + 1}. [${step.status}] stepId=\`${step.id}\` ${step.description}${step.files?.length ? `（文件：${step.files.join('、')}）` : ''}${step.result ? `；结果：${step.result}` : ''}`,
  ).join('\n');
  const trace = events.filter((event) => event.planId === plan.id).slice(-40).map((event) =>
    `- ${new Date(event.timestamp).toISOString()} ${event.success ? '成功' : '失败'} ${event.toolName}：${event.detail}`,
  ).join('\n');
  return getActivePromptManager().render('task.execution.context', {
    planTitle: plan.title,
    planVersion: plan.version,
    objective: plan.objective,
    analysis: plan.analysis || '无',
    steps: steps || '（无步骤）',
    verification: plan.verification.join('；') || '完成后进行适当验证',
    trace: trace || '暂无',
    instructions: getPromptText('task.execution.instructions'),
  });
}
