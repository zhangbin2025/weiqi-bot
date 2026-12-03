/** 全局唯一当前任务及其执行记录；与聊天会话解耦。 */
export type TaskPlanStatus = 'running' | 'completed' | 'failed';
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
  return Boolean(plan && (plan.status === 'running' || plan.status === 'failed'));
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
  return [
    '【当前唯一任务｜执行交接】',
    `计划：${plan.title}（版本 ${plan.version}）`,
    `目标：${plan.objective}`,
    `分析：${plan.analysis || '无'}`,
    '步骤：', steps || '（无步骤）',
    `验收：${plan.verification.join('；') || '完成后进行适当验证'}`,
    `之前的执行记录：\n${trace || '暂无'}`,
    '执行要求：这是系统唯一的当前任务。用户的后续消息可能是补充、纠正或继续，也可能是新任务；结合当前消息判断。若用户开始新任务，调用 task_plan_save 创建新任务，宿主会立即替换并停止旧任务。若是继续当前任务，直接从未完成步骤继续；已完成步骤不得盲目重放。重试有副作用的操作前先检查实际状态。每完成一个步骤，使用 task_plan_step_update 更新状态和结果；全部步骤和验收完成后标记 completed。不要要求用户确认计划。',
  ].join('\n\n');
}
