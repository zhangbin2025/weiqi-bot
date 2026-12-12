/**
 * 聊天任务档案管理。
 *
 * 任务计划、执行轨迹、活动任务指针和会话绑定独立于聊天消息存储；
 * 仍使用既有 FavoriteService 分类与数据格式，保持旧数据兼容。
 */
import type { IFavoriteService } from '../../services/favorite/IFavoriteService';
import type { ChatAttachment } from '../chat/ChatAttachment';
import { isChatAttachmentRef, type IChatAttachmentStore } from '../chat/ChatAttachmentStore';
import type { ChatMessage } from './ChatHistoryManager';
import type { TaskExecutionEvent, TaskPlan, TaskPlanDraft, TaskPlanStatus, TaskStepStatus } from '../chat/TaskPlan';

export class ChatTaskManager {
  constructor(
    private readonly favoriteService: IFavoriteService,
    private readonly readSessionMessages: (sessionId?: string) => Promise<ChatMessage[]>,
    private readonly attachmentStore?: IChatAttachmentStore,
  ) {}

  /** 任务记录独立保存；active 仅指向当前在线任务，不代表任务记录只有一条。 */
  private async readTaskRecord(taskId: string): Promise<{ taskPlan: TaskPlan; taskExecutionTrace: TaskExecutionEvent[] } | null> {
    const favorite = await this.favoriteService.getFavorite('chat-task', taskId);
    const data = favorite?.data as { taskPlan?: TaskPlan; taskExecutionTrace?: TaskExecutionEvent[] } | undefined;
    return data?.taskPlan ? { taskPlan: data.taskPlan, taskExecutionTrace: data.taskExecutionTrace ?? [] } : null;
  }

  private async writeTaskRecord(plan: TaskPlan, trace: TaskExecutionEvent[]): Promise<void> {
    const existing = await this.readTaskRecord(plan.id);
    if (existing?.taskPlan.status === 'completed') {
      throw new Error('已完成任务只读，不能修改；如需继续工作，请新建任务');
    }
    await this.favoriteService.addFavorite('chat-task', plan.id, { taskPlan: plan, taskExecutionTrace: trace });
  }

  private async getActiveTaskId(): Promise<string | null> {
    const active = await this.favoriteService.getFavorite('chat-active-task', 'current');
    const taskId = active?.data?.['taskId'];
    if (typeof taskId === 'string') return taskId;
    // 兼容旧版单条 current 记录：首次读取时迁移为独立任务记录。
    const legacy = active?.data as { taskPlan?: TaskPlan; taskExecutionTrace?: TaskExecutionEvent[] } | undefined;
    if (legacy?.taskPlan) {
      await this.writeTaskRecord(legacy.taskPlan, legacy.taskExecutionTrace ?? []);
      await this.favoriteService.addFavorite('chat-active-task', 'current', { taskId: legacy.taskPlan.id });
      return legacy.taskPlan.id;
    }
    return null;
  }

  async getCurrentTaskPlan(sessionId?: string): Promise<TaskPlan | null> {
    const taskId = await this.getActiveTaskId();
    if (!taskId) return null;
    if (sessionId && !(await this.getSessionTaskIds(sessionId)).includes(taskId)) return null;
    return (await this.readTaskRecord(taskId))?.taskPlan ?? null;
  }

  async getTaskPlan(taskId: string): Promise<TaskPlan | null> {
    return (await this.readTaskRecord(taskId))?.taskPlan ?? null;
  }

  /** 读取任务档案的全部结构化内容；原会话消息作为任务背景一并归档读取。 */
  async getTaskResource(taskId: string): Promise<{
    taskPlan: TaskPlan;
    taskExecutionTrace: TaskExecutionEvent[];
    messages: ChatMessage[];
  } | null> {
    const record = await this.readTaskRecord(taskId);
    if (!record) return null;
    const messages = record.taskPlan.sessionId
      ? await this.readSessionMessages(record.taskPlan.sessionId)
      : [];
    const resourceMessages = this.attachmentStore
      ? await Promise.all(messages.map(async (message) => ({
        ...message,
        ...(message.attachments ? {
          attachments: await Promise.all(message.attachments.map(async (entry) => {
            if (!isChatAttachmentRef(entry)) return entry;
            try { return await this.attachmentStore!.load(entry); } catch { return entry; }
          })),
        } : {}),
      })))
      : messages;
    return { ...record, messages: resourceMessages };
  }

  async getAllTaskPlans(): Promise<TaskPlan[]> {
    await this.getActiveTaskId(); // 兼容迁移旧版 current 单条任务记录
    const favorites = await this.favoriteService.getFavorites({ category: 'chat-task' });
    return favorites.map((item) => (item.data as { taskPlan?: TaskPlan } | undefined)?.taskPlan)
      .filter((plan): plan is TaskPlan => Boolean(plan))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async getSessionTaskPlans(sessionId: string): Promise<TaskPlan[]> {
    const ids = await this.getSessionTaskIds(sessionId);
    const plans = await Promise.all(ids.map((id) => this.getTaskPlan(id)));
    return plans.filter((plan): plan is TaskPlan => Boolean(plan)).sort((a, b) => b.createdAt - a.createdAt);
  }

  async getSessionTaskIds(sessionId: string): Promise<string[]> {
    const favorite = await this.favoriteService.getFavorite('chat-task-session-binding', sessionId);
    const ids = favorite?.data?.['taskIds'];
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  }

  async bindTasksToSession(sessionId: string, taskIds: readonly string[]): Promise<void> {
    if (!sessionId) throw new Error('会话 ID 不能为空');
    const requestedIds = [...new Set(taskIds)];
    const existing = await this.getSessionTaskIds(sessionId);
    const plans = await this.getAllTaskPlans();
    const byId = new Map(plans.map((plan) => [plan.id, plan]));
    const next = [...new Set([...existing, ...requestedIds.filter((id) => byId.has(id))])];
    // 一个会话只保留一个未完成任务；本次新绑定的未完成任务优先，已完成任务不受限制。
    const resumable = next.filter((id) => {
      const status = byId.get(id)?.status;
      return status === 'pending' || status === 'running' || status === 'failed';
    });
    const keep = [...requestedIds].reverse().find((id) => resumable.includes(id)) ?? resumable[0];
    const limited = next.filter((id) => !resumable.includes(id) || id === keep);
    await this.favoriteService.addFavorite('chat-task-session-binding', sessionId, { taskIds: limited });
  }

  async setSessionTaskBindings(sessionId: string, taskIds: readonly string[]): Promise<void> {
    if (!sessionId) throw new Error('会话 ID 不能为空');
    const plans = await this.getAllTaskPlans();
    const byId = new Map(plans.map((plan) => [plan.id, plan]));
    const next = [...new Set(taskIds)].filter((id) => byId.has(id));
    // UI 勾选列表按创建时间倒序，优先保留最靠前（最新）的未完成任务。
    const resumable = next.filter((id) => ['pending', 'running', 'failed'].includes(byId.get(id)?.status ?? ''));
    const keep = resumable[0];
    const limited = next.filter((id) => !resumable.includes(id) || id === keep);
    const existing = await this.favoriteService.getFavorite('chat-task-session-binding', sessionId);
    if (!limited.length) {
      if (existing) await this.favoriteService.removeFavorite(existing.id);
      return;
    }
    await this.favoriteService.addFavorite('chat-task-session-binding', sessionId, { taskIds: limited });
  }

  async clearSessionTaskBindings(sessionId: string): Promise<void> {
    const favorite = await this.favoriteService.getFavorite('chat-task-session-binding', sessionId);
    if (favorite) await this.favoriteService.removeFavorite(favorite.id);
  }

  async unbindTaskFromSession(sessionId: string, taskId: string): Promise<void> {
    const next = (await this.getSessionTaskIds(sessionId)).filter((id) => id !== taskId);
    if (next.length) await this.favoriteService.addFavorite('chat-task-session-binding', sessionId, { taskIds: next });
    else {
      const favorite = await this.favoriteService.getFavorite('chat-task-session-binding', sessionId);
      if (favorite) await this.favoriteService.removeFavorite(favorite.id);
    }
  }

  /** 用户显式选择一个已绑定任务作为当前执行任务。 */
  async activateTask(taskId: string, sessionId: string): Promise<TaskPlan> {
    if (!(await this.getSessionTaskIds(sessionId)).includes(taskId)) throw new Error('请先将任务绑定到当前会话');
    const target = await this.readTaskRecord(taskId);
    if (!target) throw new Error('任务不存在');
    if (!['pending', 'failed', 'running'].includes(target.taskPlan.status)) throw new Error('已完成任务不能继续执行');
    // 设为当前时同步收敛会话绑定：其它未完成任务解绑，已完成任务仍保留。
    const sessionIds = await this.getSessionTaskIds(sessionId);
    const plans = await Promise.all(sessionIds.map((id) => this.getTaskPlan(id)));
    const retained = sessionIds.filter((id, index) => id === taskId || plans[index]?.status === 'completed');
    if (!retained.includes(taskId)) retained.push(taskId);
    await this.setSessionTaskBindings(sessionId, retained);
    const current = await this.getCurrentTaskPlan();
    if (current && current.id !== taskId && current.status === 'running') {
      const currentRecord = await this.readTaskRecord(current.id);
      if (currentRecord) await this.writeTaskRecord({ ...current, status: 'pending', updatedAt: Date.now() }, currentRecord.taskExecutionTrace);
    }
    const plan = { ...target.taskPlan, status: 'running' as const, updatedAt: Date.now() };
    await this.writeTaskRecord(plan, target.taskExecutionTrace);
    await this.favoriteService.addFavorite('chat-active-task', 'current', { taskId });
    return plan;
  }

  async deleteTask(taskId: string): Promise<void> {
    const favorite = await this.favoriteService.getFavorite('chat-task', taskId);
    if (!favorite) return;
    await this.favoriteService.removeFavorite(favorite.id);
    if (await this.getActiveTaskId() === taskId) {
      const active = await this.favoriteService.getFavorite('chat-active-task', 'current');
      if (active) await this.favoriteService.removeFavorite(active.id);
    }
    const bindings = await this.favoriteService.getFavorites({ category: 'chat-task-session-binding' });
    for (const binding of bindings) {
      const ids = (binding.data?.['taskIds'] as string[] | undefined) ?? [];
      const next = ids.filter((id) => id !== taskId);
      if (next.length) await this.favoriteService.addFavorite('chat-task-session-binding', binding.key, { taskIds: next });
      else await this.favoriteService.removeFavorite(binding.id);
    }
  }

  async deleteTasksOlderThan(days: number): Promise<number> {
    if (!Number.isFinite(days) || days < 0) throw new Error('天数必须是非负数');
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const tasks = await this.getAllTaskPlans();
    const activeId = await this.getActiveTaskId();
    const removed = tasks.filter((plan) => plan.createdAt < cutoff);
    for (const plan of removed) {
      const favorite = await this.favoriteService.getFavorite('chat-task', plan.id);
      if (favorite) await this.favoriteService.removeFavorite(favorite.id);
    }
    if (activeId && removed.some((plan) => plan.id === activeId)) {
      const active = await this.favoriteService.getFavorite('chat-active-task', 'current');
      if (active) await this.favoriteService.removeFavorite(active.id);
    }
    if (removed.length) {
      const removedIds = new Set(removed.map((plan) => plan.id));
      const bindings = await this.favoriteService.getFavorites({ category: 'chat-task-session-binding' });
      for (const binding of bindings) {
        const data = binding.data as { taskIds?: string[] } | undefined;
        const next = (data?.taskIds ?? []).filter((id) => !removedIds.has(id));
        if (next.length) await this.favoriteService.addFavorite('chat-task-session-binding', binding.key, { taskIds: next });
        else await this.favoriteService.removeFavorite(binding.id);
      }
    }
    return removed.length;
  }

  /** 新任务成为当前在线任务；旧任务转为 pending，但记录和会话绑定均保留。 */
  async saveTaskPlan(draft: TaskPlanDraft, sessionId?: string): Promise<TaskPlan> {
    if (!draft.title.trim() || !draft.objective.trim() || draft.steps.length === 0 || draft.steps.length > 50
      || draft.steps.some((step) => !step.description.trim())) {
      throw new Error('任务计划必须包含标题、目标和至少一个非空步骤');
    }
    const stepIds = draft.steps.map((step, index) => step.id?.trim() || `step-${index + 1}`);
    if (new Set(stepIds).size !== stepIds.length) throw new Error('任务计划步骤 ID 不能重复');
    const previous = await this.getCurrentTaskPlan();
    if (previous?.status === 'running') {
      const pending = { ...previous, status: 'pending' as const, updatedAt: Date.now() };
      const previousRecord = await this.readTaskRecord(previous.id);
      await this.writeTaskRecord(pending, previousRecord?.taskExecutionTrace ?? []);
    }
    const now = Date.now();
    const plan: TaskPlan = {
      id: `task:${now}:${Math.random().toString(36).slice(2, 8)}`,
      ...(sessionId ? { sessionId } : {}),
      version: 1,
      title: draft.title.trim().slice(0, 120),
      objective: draft.objective.trim().slice(0, 2000),
      analysis: draft.analysis?.trim().slice(0, 4000) ?? '',
      steps: draft.steps.map((step, index) => ({
        id: stepIds[index]!, description: step.description.trim().slice(0, 1000),
        ...(step.files?.length ? { files: step.files.slice(0, 50).map((file) => file.slice(0, 300)) } : {}),
        status: 'pending' as const,
      })),
      verification: (draft.verification ?? []).slice(0, 30).map((item) => item.slice(0, 500)),
      status: 'running', createdAt: now, updatedAt: now,
    };
    await this.writeTaskRecord(plan, []);
    await this.favoriteService.addFavorite('chat-active-task', 'current', { taskId: plan.id });
    if (sessionId) await this.bindTasksToSession(sessionId, [plan.id]);
    return plan;
  }

  async setCurrentTaskPlanStatus(status: TaskPlanStatus, sessionId?: string): Promise<TaskPlan | null> {
    const current = await this.getCurrentTaskPlan(sessionId);
    if (!current) return null;
    const record = await this.readTaskRecord(current.id);
    if (!record) return null;
    const plan = { ...current, status, updatedAt: Date.now() };
    await this.writeTaskRecord(plan, record.taskExecutionTrace);
    return plan;
  }

  async updateCurrentTaskPlanStep(stepId: string, status: TaskStepStatus, result?: string, sessionId?: string): Promise<TaskPlan | null> {
    const current = await this.getCurrentTaskPlan(sessionId);
    if (!current || current.status !== 'running') return null;
    const record = await this.readTaskRecord(current.id);
    if (!record) return null;
    const matchedStep = current.steps.find((step) => step.id === stepId);
    const ordinal = !matchedStep && /^[1-9]\d*$/.test(stepId) ? Number(stepId) - 1 : -1;
    const targetStepId = matchedStep?.id ?? (ordinal >= 0 && ordinal < current.steps.length ? current.steps[ordinal]!.id : null);
    if (!targetStepId) {
      const available = current.steps.map((step, index) => `${index + 1}=\`${step.id}\``).join('、');
      throw new Error(`计划中不存在步骤 ${stepId}。请使用有效步骤序号或 stepId：${available}`);
    }
    const steps = current.steps.map((step) => step.id === targetStepId
      ? { ...step, status, ...(result !== undefined ? { result } : {}) } : step);
    const allCompleted = steps.length > 0 && steps.every((step) => step.status === 'completed');
    const hasFailure = steps.some((step) => step.status === 'failed');
    const plan: TaskPlan = { ...current, steps, status: allCompleted ? 'completed' : hasFailure ? 'failed' : 'running', updatedAt: Date.now() };
    await this.writeTaskRecord(plan, record.taskExecutionTrace);
    return plan;
  }

  async appendTaskExecutionEvent(event: Omit<TaskExecutionEvent, 'id' | 'timestamp'>, sessionId?: string): Promise<void> {
    if (sessionId && !(await this.getSessionTaskIds(sessionId)).includes(event.planId)) return;
    if (await this.getActiveTaskId() !== event.planId) return;
    const record = await this.readTaskRecord(event.planId);
    if (!record || record.taskPlan.status !== 'running') return;
    const trace = [...record.taskExecutionTrace, {
      ...event, id: `exec:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`, timestamp: Date.now(),
    }];
    await this.writeTaskRecord(record.taskPlan, trace);
  }

  async getTaskExecutionTrace(taskId: string): Promise<TaskExecutionEvent[]> {
    return (await this.readTaskRecord(taskId))?.taskExecutionTrace ?? [];
  }

  async getCurrentTaskExecutionTrace(sessionId?: string): Promise<TaskExecutionEvent[]> {
    const taskId = await this.getActiveTaskId();
    if (!taskId || (sessionId && !(await this.getSessionTaskIds(sessionId)).includes(taskId))) return [];
    return this.getTaskExecutionTrace(taskId);
  }
}
