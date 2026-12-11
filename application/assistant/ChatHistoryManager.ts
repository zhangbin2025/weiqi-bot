/**
 * 聊天历史管理器
 * @description 管理聊天会话历史，使用 FavoriteService 存储
 */
import type { IFavoriteService } from '../../services/favorite/IFavoriteService';
import type { ChatAttachment } from '../chat/ChatAttachment';
import {
  isChatAttachmentRef, type ChatAttachmentEntry, type ChatAttachmentRef, type IChatAttachmentStore,
} from '../chat/ChatAttachmentStore';
import { clampTitle } from '../chat/SessionTitle';
import type { TaskExecutionEvent, TaskPlan, TaskPlanDraft, TaskPlanStatus, TaskStepStatus } from '../chat/TaskPlan';
/** 聊天消息 */
export interface ChatMessage {
  /** 页面内稳定标识：用于删除按钮精确定位；老会话没有该字段时按原始字段回退。 */
  messageId?: string;
  /** 角色 */
  role: 'user' | 'assistant';
  /** 消息内容（纯文本，附件绝不塞进来：否则 markdown/标题/URL 卡片会误伤 base64） */
  content: string;
  /**
   * 随消息保存的附件引用；旧会话可能仍含内嵌附件，加载时惰性迁移。
   * 附件本体独立存储，请求时按当前会话消息解析引用。
   */
  attachments?: ChatAttachmentEntry[];
  /** 识别的意图 */
  intent?: string;
  /** 提取的实体 */
  entities?: Record<string, unknown>;
  /** 任务 ID（用于后台任务消息） */
  taskId?: string;
  /** 任务是否已完成（避免重复查询） */
  taskCompleted?: boolean;
  /** 跳转 URL（如果有） */
  actionUrl?: string;
  /** 跳转按钮文本 */
  actionText?: string;
  /** 消息变体：'chat' 表示 LLM 闲聊回复，仅用于渲染时显示「聊天」意图标识（不影响分类/跳转规则） */
  variant?: 'chat';
  /**
   * 宿主生成的结构化 markdown 展示块，只给用户看、不进模型上下文。
   * 刻意与 content 分栏：buildConversationMessages 只消费
   * content，所以刷新后由 ChatPage.renderSession 回放展示，但绝不会被重新喂给模型。
   * 安全前提同 IMessageRenderer：外部数据已由宿主在生成侧逐项转义。
   */
  displayMarkdown?: string;
  /** 时间戳 */
  timestamp: number;
}
/** 会话数据 */
export interface ChatSessionData {
  /** 会话标题 */
  title: string;
  /** 消息列表 */
  messages: ChatMessage[];
  /** 创建时间 */
  createdAt: number;
  /** 更新时间 */
  updatedAt: number;
  /**
   * 会话绑定的模型角色 id（见 application/chat/ChatRole）。
   * 可选：老会话没有此字段时按默认角色（闲聊）处理，向后兼容。
   * 角色归属会话数据本身，不放在页面侧 localStorage —— 否则换设备、
   * 清缓存或从历史列表打开时可能弄错角色。
   */
  role?: string;
}
/** 会话项 */
export interface ChatSession {
  /** 收藏 ID */
  id: string;
  /** 会话 ID */
  sessionId: string;
  /** 会话数据 */
  data: ChatSessionData;
  /** 备注 */
  note?: string | undefined;
}
/**
 * 聊天历史管理器
 */
export class ChatHistoryManager {
  private readonly favoriteService: IFavoriteService;
  private readonly category: string;
  private currentSessionId: string | null = null;
  private currentMessages: ChatMessage[] = [];
  private readonly onSessionClear: ((sessionId: string) => Promise<void>) | undefined;
  /**
   * @param category 会话存储分类。功能助手用默认 'chat-session'；
   *   独立对话页传 'chat-conversation'，两套会话互不干扰，导出/清空天然隔离。
   */
  constructor(
    favoriteService: IFavoriteService,
    category: string = 'chat-session',
    onSessionClear?: (sessionId: string) => Promise<void>,
    private readonly attachmentStore?: IChatAttachmentStore,
  ) {
    this.favoriteService = favoriteService;
    this.category = category;
    this.onSessionClear = onSessionClear;
  }
  /**
   * 创建新会话
   */
  async createSession(title?: string): Promise<string> {
    const sessionId = `session:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    const now = Date.now();
    this.currentSessionId = sessionId;
    this.currentMessages = [];
    // 保存到收藏
    await this.favoriteService.addFavorite(
      this.category,
      sessionId,
      {
        title: title || this.generateTitle(),
        messages: [],
        createdAt: now,
        updatedAt: now,
      }
    );
    return sessionId;
  }
  /**
   * 获取当前会话（同步，只有 id + 内存消息，不读存储）
   */
  getCurrentSession(): { sessionId: string; messages: ChatMessage[] } | null {
    if (!this.currentSessionId) return null;
    return {
      sessionId: this.currentSessionId,
      messages: this.currentMessages,
    };
  }
  /**
   * 获取当前会话（含已持久化的标题）
   *
   * 标题以会话数据里的 title 为准：模型精炼后的短标题写在这里，
   * 页面显示时不再从消息里重算，否则「写了 title 却没读」会让精炼白做。
   */
  async getCurrentSessionWithTitle(): Promise<{
    sessionId: string; messages: ChatMessage[]; title: string;
  } | null> {
    if (!this.currentSessionId) return null;
    const favorite = await this.favoriteService.getFavorite(this.category, this.currentSessionId);
    const stored = favorite?.data as unknown as ChatSessionData | undefined;
    const title = stored?.title?.trim()
      || clampTitle(this.currentMessages.find((m) => m.role === 'user')?.content ?? '');
    return {
      sessionId: this.currentSessionId,
      messages: this.currentMessages,
      title: clampTitle(title),
    };
  }
  /**
   * 获取所有会话
   */
  async getAllSessions(): Promise<ChatSession[]> {
    const favorites = await this.favoriteService.getFavorites({ category: this.category });
    return favorites.map(fav => ({
      id: fav.id,
      sessionId: fav.key,
      data: (fav.data as unknown as ChatSessionData),
      note: fav.note,
    }));
  }
  /**
   * 加载会话
   */
  async loadSession(sessionId: string): Promise<ChatMessage[] | null> {
    const favorite = await this.favoriteService.getFavorite(this.category, sessionId);
    if (!favorite) return null;
    this.currentSessionId = sessionId;
    this.currentMessages = ((favorite.data as unknown) as ChatSessionData).messages || [];
    await this.migrateLegacyAttachments();
    return this.currentMessages;
  }
  /**
   * 添加消息到当前会话
   */
  async addMessage(message: Omit<ChatMessage, 'timestamp'>, sessionId = this.currentSessionId): Promise<ChatMessage> {
    if (!sessionId) {
      await this.createSession();
      sessionId = this.currentSessionId;
    }
    if (!sessionId) throw new Error('添加消息时没有活动会话');
    const storedMessage = await this.storeMessageAttachments(message);
    const fullMessage: ChatMessage = {
      ...storedMessage,
      messageId: storedMessage.messageId ?? `msg:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      timestamp: Date.now(),
    };
    if (sessionId === this.currentSessionId) {
      this.currentMessages.push(fullMessage);
      try {
        await this.saveCurrentSession();
      } catch (error) {
        this.currentMessages.pop();
        await this.collectUnreferencedAttachments(fullMessage.attachments ?? []);
        throw error;
      }
      return fullMessage;
    }
    const current = await this.readSessionData(sessionId);
    try {
      await this.writeSessionData(sessionId, { ...current, messages: [...(current.messages ?? []), fullMessage] });
    } catch (error) {
      await this.collectUnreferencedAttachments(fullMessage.attachments ?? []);
      throw error;
    }
    return fullMessage;
  }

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
      ? await this.getSessionMessages(record.taskPlan.sessionId)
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

  private async readCurrentSessionData(): Promise<ChatSessionData> {
    if (!this.currentSessionId) throw new Error('当前没有活动会话');
    return this.readSessionData(this.currentSessionId);
  }

  private async readSessionData(sessionId: string): Promise<ChatSessionData> {
    const favorite = await this.favoriteService.getFavorite(this.category, sessionId);
    const data = favorite?.data as unknown as ChatSessionData | undefined;
    return data ?? {
      title: '新对话',
      messages: sessionId === this.currentSessionId ? this.currentMessages : [],
      createdAt: Date.now(), updatedAt: Date.now(),
    };
  }

  private async writeCurrentSessionData(data: ChatSessionData): Promise<void> {
    if (!this.currentSessionId) throw new Error('当前没有活动会话');
    await this.writeSessionData(this.currentSessionId, data);
  }

  private async writeSessionData(sessionId: string, data: ChatSessionData): Promise<void> {
    await this.favoriteService.addFavorite(this.category, sessionId, {
      ...data,
      messages: sessionId === this.currentSessionId ? this.currentMessages : data.messages,
      updatedAt: Date.now(),
    } as unknown as Record<string, unknown>);
  }

  /**
   * 把工具本轮读到的资源附件补写进「最后一条 user 消息」。
   *
   * 时序说明：用户消息在发模型前就已落盘（buildConversationMessages 要读），
   * 而工具附件直到 agent loop 跑完才知道。补写是为了**下一轮追问**能重放这些
   * 资源（用户决策第 6 点），本轮 loop 内部已自行把 parts 追加进内存消息。
   * 多次调用是合并语义，不覆盖用户原有附件。
   */
  async appendAttachmentsToLastUser(attachments: ChatAttachment[], sessionId = this.currentSessionId): Promise<void> {
    if (!sessionId || attachments.length === 0) return;
    const current = sessionId === this.currentSessionId ? null : await this.readSessionData(sessionId);
    const messages = current ? (current.messages ?? []) : this.currentMessages;
    const target = [...messages].reverse().find((message) => message.role === 'user');
    if (!target) return;
    const storedAttachments = await this.storeAttachments(attachments);
    const existing = target.attachments ?? [];
    target.attachments = [...existing, ...storedAttachments];
    try {
      if (current) await this.writeSessionData(sessionId, { ...current, messages });
      else await this.saveCurrentSession();
    } catch (error) {
      target.attachments = existing;
      await this.collectUnreferencedAttachments(storedAttachments);
      throw error;
    }
  }

  /**
   * 更新最后一条 assistant 消息
   * 
   * @deprecated 已废弃，请使用 updateMessageByTaskId
   */
  async updateLastAssistantMessage(newContent: string): Promise<void> {
    if (!this.currentSessionId || this.currentMessages.length === 0) {
      return;
    }
    
    // 找到最后一条 assistant 消息
    for (let i = this.currentMessages.length - 1; i >= 0; i--) {
      if (this.currentMessages[i]!.role === 'assistant') {
        this.currentMessages[i]!.content = newContent;
        this.currentMessages[i]!.timestamp = Date.now();
        break;
      }
    }
    
    // 保存更新
    await this.saveCurrentSession();
  }
  
  /**
   * 根据 taskId 更新消息内容（全量更新）
   * 
   * 这是唯一的更新消息历史的方法，确保全量读取、局部修改、全量写入
   * 
   * @param taskId 任务 ID
   * @param newContent 新的消息内容
   * @param taskCompleted 任务是否已完成（可选）
   * @returns 是否找到并更新了消息
   */
  async updateMessageByTaskId(taskId: string, newContent: string, taskCompleted?: boolean): Promise<boolean> {
    if (!this.currentSessionId) {
      return false;
    }
    
    // 遍历所有消息，找到匹配的消息
    let found = false;
    for (let i = 0; i < this.currentMessages.length; i++) {
      if (this.currentMessages[i]!.taskId === taskId) {
        this.currentMessages[i]!.content = newContent;
        // 如果提供了 taskCompleted 参数，更新该字段
        if (taskCompleted !== undefined) {
          this.currentMessages[i]!.taskCompleted = taskCompleted;
        }
        // 不更新时间戳，保持原始时间，避免消息乱序
        // this.currentMessages[i]!.timestamp = Date.now();
        found = true;
        break;
      }
    }
    
    if (found) {
      // 保存更新（全量写回）
      await this.saveCurrentSession();
    }
    
    return found;
  }
  
  /**
   * 检查 taskId 是否存在于当前会话的消息中
   * 
   * @param taskId 任务 ID
   * @returns 是否存在
   */
  hasTaskId(taskId: string): boolean {
    if (!this.currentSessionId || this.currentMessages.length === 0) {
      return false;
    }
    
    return this.currentMessages.some(msg => msg.taskId === taskId);
  }
  
  /** 删除当前会话中的指定消息；优先按稳定 messageId，老会话回退到原始字段匹配。 */
  async deleteMessage(
    role: ChatMessage['role'],
    content: string,
    timestamp?: number,
    messageId?: string,
  ): Promise<boolean> {
    if (!this.currentSessionId) return false;
    let index = -1;
    if (messageId) {
      index = this.currentMessages.findIndex((message) => message.messageId === messageId);
    } else if (timestamp !== undefined) {
      index = this.currentMessages.findIndex((message) => message.role === role
        && message.content === content && message.timestamp === timestamp);
    } else {
      for (let i = this.currentMessages.length - 1; i >= 0; i--) {
        const message = this.currentMessages[i];
        if (message?.role === role && message.content === content) {
          index = i;
          break;
        }
      }
    }
    if (index < 0) return false;
    const removed = this.currentMessages.splice(index, 1)[0];
    await this.saveCurrentSession();
    await this.collectUnreferencedAttachments(removed?.attachments ?? []);
    return true;
  }

  /**
   * 获取当前会话的所有消息
   * 
   * @returns 消息列表
   */
  getMessages(): ChatMessage[] {
    return this.currentMessages;
  }

  /** 读取指定会话的消息；后台任务可在 UI 切换会话后继续读取原会话。 */
  async getSessionMessages(sessionId = this.currentSessionId): Promise<ChatMessage[]> {
    if (!sessionId) return [];
    return sessionId === this.currentSessionId ? this.currentMessages : (await this.readSessionData(sessionId)).messages ?? [];
  }

  /** 仅在模型请求边界解析引用；会话内存与持久化仍只保留引用。 */
  async resolveAttachmentsForModel(messageIndexes?: readonly number[], sessionId = this.currentSessionId): Promise<ChatMessage[]> {
    const messages = await this.getSessionMessages(sessionId);
    if (!this.attachmentStore) return messages;
    const selected = messageIndexes ? new Set(messageIndexes) : null;
    return Promise.all(messages.map(async (message, index) => {
      if (selected && !selected.has(index)) return message;
      return {
        ...message,
        ...(message.attachments ? {
          attachments: await Promise.all(message.attachments.map((entry) =>
            isChatAttachmentRef(entry) ? this.attachmentStore!.load(entry) : Promise.resolve(entry),
          )),
        } : {}),
      };
    }));
  }

  private async storeAttachments(attachments: ChatAttachment[]): Promise<ChatAttachmentEntry[]> {
    if (!this.attachmentStore) return attachments;
    const stored: ChatAttachmentRef[] = [];
    try {
      for (const attachment of attachments) stored.push(await this.attachmentStore.save(attachment));
      return stored;
    } catch (error) {
      await Promise.all(stored.map((ref) => this.attachmentStore!.delete(ref).catch(() => undefined)));
      throw error;
    }
  }

  private async storeMessageAttachments<T extends { attachments?: ChatAttachmentEntry[] }>(message: T): Promise<T> {
    if (!this.attachmentStore || !message.attachments?.length) return message;
    const attachments: ChatAttachmentEntry[] = [];
    const created: ChatAttachmentRef[] = [];
    try {
      for (const entry of message.attachments) {
        if (isChatAttachmentRef(entry)) attachments.push(entry);
        else {
          const ref = await this.attachmentStore.save(entry);
          created.push(ref);
          attachments.push(ref);
        }
      }
      return { ...message, attachments };
    } catch (error) {
      await Promise.all(created.map((ref) => this.attachmentStore!.delete(ref).catch(() => undefined)));
      throw error;
    }
  }

  private async migrateLegacyAttachments(): Promise<void> {
    if (!this.attachmentStore) return;
    let changed = false;
    const migrated: ChatMessage[] = [];
    for (const message of this.currentMessages) {
      const next = await this.storeMessageAttachments(message);
      migrated.push(next);
      if (next !== message) changed = true;
    }
    if (changed) {
      const previous = this.currentMessages;
      this.currentMessages = migrated;
      try {
        await this.saveCurrentSession();
      } catch (error) {
        this.currentMessages = previous;
        const created = migrated.flatMap((message) => message.attachments ?? [])
          .filter(isChatAttachmentRef);
        await this.collectUnreferencedAttachments(created);
        throw error;
      }
    }
  }

  private async collectUnreferencedAttachments(candidates: ChatAttachmentEntry[]): Promise<void> {
    if (!this.attachmentStore || candidates.length === 0) return;
    const ids = new Map<string, ChatAttachmentRef>();
    for (const entry of candidates) if (isChatAttachmentRef(entry)) ids.set(entry.id, entry);
    if (!ids.size) return;
    const referenced = new Set<string>();
    let sessions: ChatSession[];
    try {
      sessions = await this.getAllSessions();
    } catch {
      // 无法确认引用关系时宁可暂时保留文件，不能误删仍在使用的附件。
      return;
    }
    for (const session of sessions) {
      for (const message of session.data.messages ?? []) {
        for (const entry of message.attachments ?? []) {
          if (isChatAttachmentRef(entry)) referenced.add(entry.id);
        }
      }
    }
    for (const [id, ref] of ids) {
      if (!referenced.has(id)) {
        try { await this.attachmentStore.delete(ref); } catch { /* orphan cleanup is best-effort */ }
      }
    }
  }
  
  /**
   * 保存当前会话
   */
  private async saveCurrentSession(): Promise<void> {
    if (!this.currentSessionId) return;
    const existing = await this.favoriteService.getFavorite(this.category, this.currentSessionId);
    const existingData = existing?.data ? (existing.data as unknown as ChatSessionData) : undefined;
    
    await this.favoriteService.addFavorite(
      this.category,
      this.currentSessionId,
      {
        title: existingData?.title || this.generateTitle(),
        messages: this.currentMessages,
        createdAt: existingData?.createdAt || Date.now(),
        updatedAt: Date.now(),
        // 角色是会话固有属性，重建 data 时必须保留，否则发一条消息就丢了
        ...(existingData?.role ? { role: existingData.role } : {}),
      }
    );
  }
  /**
   * 生成会话标题
   */
  private generateTitle(): string {
    if (this.currentMessages.length === 0) {
      return '新对话';
    }
    // 用第一条用户消息作为兜底标题，长度统一走 clampTitle（会话标题展示上限）
    const firstUserMsg = this.currentMessages.find(m => m.role === 'user');
    return firstUserMsg ? clampTitle(firstUserMsg.content) : '新对话';
  }
  /**
   * 设置当前会话标题（首轮先写短兜底，随后由模型精炼结果覆盖）。
   * 保留 createdAt 与 updatedAt，避免改标题影响会话排序。写入前统一压到展示上限。
   */
  async setCurrentSessionTitle(title: string, sessionId = this.currentSessionId): Promise<void> {
    if (!sessionId) return;
    if (sessionId !== this.currentSessionId) {
      const current = await this.readSessionData(sessionId);
      await this.writeSessionData(sessionId, { ...current, title: clampTitle(title) });
      return;
    }
    const existing = await this.favoriteService.getFavorite(this.category, sessionId);
    const existingData = existing?.data ? (existing.data as unknown as ChatSessionData) : undefined;
    await this.favoriteService.addFavorite(
      this.category,
      sessionId,
      {
        title: clampTitle(title),
        messages: this.currentMessages,
        createdAt: existingData?.createdAt || Date.now(),
        // 标题精炼是展示层旁路操作，不应把会话顶到历史列表最前面
        updatedAt: existingData?.updatedAt ?? Date.now(),
        ...(existingData?.role ? { role: existingData.role } : {}),
      },
    );
  }

  /**
   * 设置当前会话的模型角色。角色一旦确定就写入会话数据，
   * 后续 addMessage / 改标题 / 清空消息都会保留它。
   */
  async setCurrentSessionRole(role: string): Promise<void> {
    if (!this.currentSessionId) return;
    const existing = await this.favoriteService.getFavorite(this.category, this.currentSessionId);
    const existingData = existing?.data ? (existing.data as unknown as ChatSessionData) : undefined;
    await this.favoriteService.addFavorite(
      this.category,
      this.currentSessionId,
      {
        title: existingData?.title || this.generateTitle(),
        messages: this.currentMessages,
        createdAt: existingData?.createdAt || Date.now(),
        updatedAt: Date.now(),
        role,
      },
    );
  }

  /** 临时交接数据清理是 best-effort，不能阻断聊天历史操作。 */
  private async clearSessionHandoffs(sessionId: string): Promise<void> {
    try {
      await this.onSessionClear?.(sessionId);
    } catch {
      // 会话历史是主操作；临时数据由 TTL 兜底清理。
    }
  }

  /**
   * 清空「当前会话」的消息，保留会话本身（空会话）。
   * 与功能助手的 clearAll()（清空全部会话）区分，供对话页菜单使用。
   */
  async clearCurrentSession(): Promise<void> {
    if (!this.currentSessionId) return;
    await this.clearSessionHandoffs(this.currentSessionId);
    const existing = await this.favoriteService.getFavorite(this.category, this.currentSessionId);
    const existingData = existing?.data ? (existing.data as unknown as ChatSessionData) : undefined;
    const removedAttachments = this.currentMessages.flatMap((message) => message.attachments ?? []);
    this.currentMessages = [];
    await this.favoriteService.addFavorite(
      this.category,
      this.currentSessionId,
      {
        title: '新对话',
        messages: [],
        createdAt: existingData?.createdAt || Date.now(),
        updatedAt: Date.now(),
        // 清空消息不改角色：会话的角色归属是固定的
        ...(existingData?.role ? { role: existingData.role } : {}),
      },
    );
    await this.collectUnreferencedAttachments(removedAttachments);
  }

  /**
   * 删除会话
   */
  async deleteSession(sessionId: string): Promise<void> {
    await this.clearSessionHandoffs(sessionId);
    const favorite = await this.favoriteService.getFavorite(this.category, sessionId);
    const removedAttachments = ((favorite?.data as unknown as ChatSessionData | undefined)?.messages ?? [])
      .flatMap((message) => message.attachments ?? []);
    if (favorite) {
      await this.favoriteService.removeFavorite(favorite.id);
    }
    await this.collectUnreferencedAttachments(removedAttachments);
    // 如果删除的是当前会话，清空
    if (this.currentSessionId === sessionId) {
      this.currentSessionId = null;
      this.currentMessages = [];
    }
  }
  /**
   * 清空所有会话
   */
  async clearAll(): Promise<void> {
    const sessions = await this.getAllSessions();
    const removedAttachments = sessions.flatMap((session) => session.data.messages.flatMap((message) => message.attachments ?? []));
    await Promise.all(sessions.map((session) => this.clearSessionHandoffs(session.sessionId)));
    await this.favoriteService.clear(this.category);
    await this.collectUnreferencedAttachments(removedAttachments);
    this.currentSessionId = null;
    this.currentMessages = [];
  }
  /**
   * 更新会话备注
   */
  async updateNote(sessionId: string, note: string): Promise<void> {
    const favorite = await this.favoriteService.getFavorite(this.category, sessionId);
    if (favorite) {
      await this.favoriteService.updateNote(favorite.id, note);
    }
  }
  /**
   * 统计会话数量
   */
  async count(): Promise<number> {
    return await this.favoriteService.count(this.category);
  }
}
