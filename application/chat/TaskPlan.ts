/**
 * 可跨会话恢复的任务计划与执行记录。
 * 聊天记录保存讨论过程；TaskPlan 保存用户确认的目标和步骤；ExecutionEvent
 * 记录真实工具执行结果。三者独立，继续任务时不需要复制整段聊天历史。
 */
export type TaskPlanStatus = 'proposed' | 'approved' | 'in_progress' | 'completed' | 'failed' | 'cancelled' | 'continued';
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
  sourceSessionId?: string;
  continuedFromSessionId?: string;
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
  return Boolean(plan && (plan.status === 'approved' || plan.status === 'in_progress' || plan.status === 'failed'));
}

/**
 * 宿主侧的副作用操作分类。模型是否主动创建任务计划不构成安全边界；
 * 对明确的远程写入/进程控制工具，以及远程 shell 中的高影响命令，必须有本轮任务计划授权。
 */
export function requiresTaskPlanApproval(toolName: string, argsJson: string): boolean {
  const name = toolName.toLowerCase();
  if (/(?:^|_)(?:file_(?:write|edit|delete|move)|plugin_(?:write|apply|rollback|delete)|skill_rename|commit|write_file|edit_block|delete_file|move_file|kill_process|force_terminate|write_pdf|create_directory|restart_service|deploy|install_package|uninstall_package)(?:_|$)/.test(name)) {
    return true;
  }
  if (!/(?:^|_)command_start$/.test(name)) return false;

  let args: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(argsJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    args = parsed as Record<string, unknown>;
  } catch {
    return false;
  }
  const command = [args['command'], args['cmd'], args['script']]
    .filter((value): value is string => typeof value === 'string')
    .join(' ');
  if (!command) return false;

  return /\b(?:systemctl\s+(?:restart|stop|start|disable|enable)|service\s+\S+\s+(?:restart|stop|start)|pm2\s+(?:restart|stop|delete|reload)|docker\s+(?:restart|stop|rm|compose\s+(?:up|down))|kill(?:all)?\b|pkill\b|shutdown\b|reboot\b|(?:npm|pnpm|yarn)\s+(?:install|uninstall|add|remove|update)\b|git\s+(?:commit|reset|clean|push|merge|rebase)\b|(?:rm|rmdir|mv|chmod|chown|mkdir|touch)\s|sed\s+-i\b|perl\s+-i\b)/i.test(command)
    || /(?:dev:restart|restart-dev\.sh|restart[-_ ]?(?:dev|server|service))/i.test(command)
    || /(?:^|\s)(?:>|>>|tee\s)/.test(command);
}

export function isExplicitTaskConfirmation(text: string): boolean {
  const value = text.trim().replace(/[\s\u3000]+/g, ' ');
  if (!value || value.length > 80) return false;
  return /^(?:(?:好的|好|可以|没问题)[，, ]*)?(?:(?:我)?(?:确认|同意)(?:按(?:照)?(?:这个|此|上述)?方案)?(?:执行|实施|开始)?|(?:按(?:照)?(?:这个|此|上述)?方案)(?:执行|实施|开始)|(?:开始|继续)(?:执行|实施|做)(?:吧|！|!|。)?|开始做吧)[。！!]*$/i.test(value);
}

export function isExplicitTaskCancellation(text: string): boolean {
  return /^(?:取消(?:这个|该)?计划|不执行了|先不做了|停止执行|取消任务)[。！!]*$/i.test(text.trim());
}

export function isContinueTaskRequest(text: string): boolean {
  return /^(?:(?:好的|好)[，, ]*)?(?:继续上次(?:的)?任务|接着上次(?:的)?任务做|恢复上次(?:的)?任务|继续之前(?:的)?任务)[。！!]*$/i.test(text.trim());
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
    '【已确认任务计划｜执行交接】',
    `计划：${plan.title}（版本 ${plan.version}）`,
    `目标：${plan.objective}`,
    `分析：${plan.analysis || '无'}`,
    '步骤：', steps || '（无步骤）',
    `验收：${plan.verification.join('；') || '完成后进行适当验证'}`,
    `之前的执行记录：\n${trace || '暂无'}`,
    '执行要求：用户已明确确认该计划。跳过重新讨论和重复制定方案，直接从未完成步骤继续；已完成步骤不得盲目重放。重试可能产生副作用的操作前，先检查实际状态。每完成一个步骤，使用 task_plan_step_update 更新状态和结果；所有步骤及验收均完成后，将计划标记为 completed。若发现计划需要实质变更，先保存新版本为 proposed 并等待用户确认，不得擅自扩大范围。',
  ].join('\n\n');
}
