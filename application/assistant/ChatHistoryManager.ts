/**
 * 聊天历史管理器
 * @description 管理聊天会话历史，使用 FavoriteService 存储
 */
import type { IFavoriteService } from '../../services/favorite/IFavoriteService';
import { ChatTaskManager } from './ChatTaskManager';
import { ChatAttachmentManager } from './ChatAttachmentManager';
import { ChatSessionLifecycleManager } from './ChatSessionLifecycleManager';
import { ChatMessageManager } from './ChatMessageManager';
import type { ChatAttachment } from '../chat/ChatAttachment';
import {
  type ChatAttachmentEntry, type IChatAttachmentStore,
} from '../chat/ChatAttachmentStore';
import { clampTitle } from '../chat/SessionTitle';
import type { ChatSessionIndex, ChatSessionSummary } from './ChatSessionIndex';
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
   * 宿主生成的结构化 markdown 展示块，默认只给用户看、不进模型上下文。
   * 用户点击「引用」后 contextLinked 才允许 buildConversationMessages 将其附加到该消息的模型内容。
   * 安全前提同 IMessageRenderer：外部数据已由宿主在生成侧逐项转义。
   */
  displayMarkdown?: string;
  /** 用户主动允许后续 LLM 引用该旁路展示块。 */
  contextLinked?: boolean;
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
  /** 会话专属的外部资料上下文，不作为聊天消息展示。 */
  initialContext?: string;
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
  private readonly taskManager: ChatTaskManager;
  private readonly attachmentManager: ChatAttachmentManager;
  private readonly sessionLifecycle: ChatSessionLifecycleManager;
  private readonly messageManager: ChatMessageManager;
  /**
   * @param category 会话存储分类。功能助手用默认 'chat-session'；
   *   独立对话页传 'chat-conversation'，两套会话互不干扰，导出/清空天然隔离。
   */
  constructor(
    favoriteService: IFavoriteService,
    category: string = 'chat-session',
    onSessionClear?: (sessionId: string) => Promise<void>,
    attachmentStore?: IChatAttachmentStore,
    private readonly sessionIndex?: ChatSessionIndex,
  ) {
    this.favoriteService = favoriteService;
    this.category = category;
    this.attachmentManager = new ChatAttachmentManager(attachmentStore, () => this.getAllSessions());
    this.messageManager = new ChatMessageManager(
      () => this.currentSessionId,
      () => this.currentMessages,
      async (sessionId) => sessionId
        ? sessionId === this.currentSessionId
          ? this.currentMessages
          : (await this.readSessionData(sessionId)).messages ?? []
        : [],
      () => this.createSession(),
      (sessionId) => this.readSessionData(sessionId),
      (sessionId, data) => this.writeSessionData(sessionId, data),
      () => this.saveCurrentSession(),
      this.attachmentManager,
    );
    this.sessionLifecycle = new ChatSessionLifecycleManager(
      favoriteService,
      category,
      () => this.getAllSessions(),
      () => this.getCurrentSession(),
      () => {
        this.currentMessages = [];
      },
      () => {
        this.currentSessionId = null;
        this.currentMessages = [];
      },
      () => this.generateTitle(),
      this.attachmentManager,
      onSessionClear,
      async (sessionId, data) => {
        if (sessionId === '*') await this.sessionIndex?.clear();
        else if (data) await this.sessionIndex?.upsert(sessionId, data);
        else await this.sessionIndex?.remove(sessionId);
      },
    );
    this.taskManager = new ChatTaskManager(
      favoriteService,
      (sessionId) => this.getSessionMessages(sessionId),
      attachmentStore,
    );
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
    const data = { title: title || this.generateTitle(), messages: [], createdAt: now, updatedAt: now };
    await this.favoriteService.addFavorite(this.category, sessionId, data);
    await this.sessionIndex?.upsert(sessionId, data);
    return sessionId;
  }
  /** 设置会话专属初始上下文；内容只进入模型 system context，不生成聊天气泡。 */
  async setCurrentSessionInitialContext(context: string, sessionId = this.currentSessionId): Promise<void> {
    if (!sessionId) throw new Error('当前没有会话');
    const existing = await this.readSessionData(sessionId);
    await this.writeSessionData(sessionId, { ...existing, initialContext: context });
  }

  /** 读取指定会话的专属初始上下文。 */
  async getSessionInitialContext(sessionId: string): Promise<string> {
    const data = await this.readSessionData(sessionId);
    return typeof data.initialContext === 'string' ? data.initialContext : '';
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
  /** 读取轻量会话索引；首次访问时从已有会话建立索引。 */
  async getSessionSummaries(offset = 0, limit = 30): Promise<ChatSessionSummary[]> {
    if (!this.sessionIndex) {
      const sessions = await this.getAllSessions();
      return sessions
        .sort((a, b) => b.data.updatedAt - a.data.updatedAt)
        .slice(offset, offset + limit)
        .map((session) => ({
          id: session.sessionId,
          sessionId: session.sessionId,
          title: session.data.title || '新对话',
          updatedAt: session.data.updatedAt,
          ...(session.data.role ? { role: session.data.role } : {}),
        }));
    }

    if (await this.sessionIndex.count() === 0) {
      const existing = await this.getAllSessions();
      for (const session of existing) {
        await this.sessionIndex.upsert(session.sessionId, {
          title: session.data.title || '新对话',
          updatedAt: session.data.updatedAt,
          ...(session.data.role ? { role: session.data.role } : {}),
        });
      }
    }
    return this.sessionIndex.list(offset, limit);
  }

  /**
   * 加载会话
   */
  async loadSession(sessionId: string): Promise<ChatMessage[] | null> {
    const favorite = await this.favoriteService.getFavorite(this.category, sessionId);
    if (!favorite) return null;
    this.currentSessionId = sessionId;
    this.currentMessages = ((favorite.data as unknown) as ChatSessionData).messages || [];
    this.currentMessages = await this.attachmentManager.migrateLegacyAttachments(
      this.currentMessages,
      async (messages) => {
        const previous = this.currentMessages;
        this.currentMessages = messages;
        try {
          await this.saveCurrentSession();
        } catch (error) {
          this.currentMessages = previous;
          throw error;
        }
      },
    );
    return this.currentMessages;
  }
  /** 添加消息到当前会话。 */
  async addMessage(message: Omit<ChatMessage, 'timestamp'>, sessionId = this.currentSessionId): Promise<ChatMessage> {
    return this.messageManager.addMessage(message, sessionId);
  }

  // 任务档案由 ChatTaskManager 管理；这里保留原有入口，避免调用方迁移。
  getCurrentTaskPlan(...args: Parameters<ChatTaskManager['getCurrentTaskPlan']>) {
    return this.taskManager.getCurrentTaskPlan(...args);
  }

  getTaskPlan(...args: Parameters<ChatTaskManager['getTaskPlan']>) {
    return this.taskManager.getTaskPlan(...args);
  }

  getTaskResource(...args: Parameters<ChatTaskManager['getTaskResource']>) {
    return this.taskManager.getTaskResource(...args);
  }

  getAllTaskPlans(...args: Parameters<ChatTaskManager['getAllTaskPlans']>) {
    return this.taskManager.getAllTaskPlans(...args);
  }

  getSessionTaskPlans(...args: Parameters<ChatTaskManager['getSessionTaskPlans']>) {
    return this.taskManager.getSessionTaskPlans(...args);
  }

  getSessionTaskIds(...args: Parameters<ChatTaskManager['getSessionTaskIds']>) {
    return this.taskManager.getSessionTaskIds(...args);
  }

  bindTasksToSession(...args: Parameters<ChatTaskManager['bindTasksToSession']>) {
    return this.taskManager.bindTasksToSession(...args);
  }

  setSessionTaskBindings(...args: Parameters<ChatTaskManager['setSessionTaskBindings']>) {
    return this.taskManager.setSessionTaskBindings(...args);
  }

  clearSessionTaskBindings(...args: Parameters<ChatTaskManager['clearSessionTaskBindings']>) {
    return this.taskManager.clearSessionTaskBindings(...args);
  }

  unbindTaskFromSession(...args: Parameters<ChatTaskManager['unbindTaskFromSession']>) {
    return this.taskManager.unbindTaskFromSession(...args);
  }

  activateTask(...args: Parameters<ChatTaskManager['activateTask']>) {
    return this.taskManager.activateTask(...args);
  }

  deleteTask(...args: Parameters<ChatTaskManager['deleteTask']>) {
    return this.taskManager.deleteTask(...args);
  }

  deleteTasksOlderThan(...args: Parameters<ChatTaskManager['deleteTasksOlderThan']>) {
    return this.taskManager.deleteTasksOlderThan(...args);
  }

  saveTaskPlan(...args: Parameters<ChatTaskManager['saveTaskPlan']>) {
    return this.taskManager.saveTaskPlan(...args);
  }

  setCurrentTaskPlanStatus(...args: Parameters<ChatTaskManager['setCurrentTaskPlanStatus']>) {
    return this.taskManager.setCurrentTaskPlanStatus(...args);
  }

  updateCurrentTaskPlanStep(...args: Parameters<ChatTaskManager['updateCurrentTaskPlanStep']>) {
    return this.taskManager.updateCurrentTaskPlanStep(...args);
  }

  appendTaskExecutionEvent(...args: Parameters<ChatTaskManager['appendTaskExecutionEvent']>) {
    return this.taskManager.appendTaskExecutionEvent(...args);
  }

  getTaskExecutionTrace(...args: Parameters<ChatTaskManager['getTaskExecutionTrace']>) {
    return this.taskManager.getTaskExecutionTrace(...args);
  }

  getCurrentTaskExecutionTrace(...args: Parameters<ChatTaskManager['getCurrentTaskExecutionTrace']>) {
    return this.taskManager.getCurrentTaskExecutionTrace(...args);
  }

  private generateTitle(): string {
    if (this.currentMessages.length === 0) return '新对话';
    const firstUserMsg = this.currentMessages.find((message) => message.role === 'user');
    return firstUserMsg ? clampTitle(firstUserMsg.content) : '新对话';
  }

  private async saveCurrentSession(): Promise<void> {
    if (!this.currentSessionId) return;
    const existing = await this.favoriteService.getFavorite(this.category, this.currentSessionId);
    const existingData = existing?.data
      ? existing.data as unknown as ChatSessionData
      : undefined;

    const data: ChatSessionData = {
      title: existingData?.title || this.generateTitle(),
      messages: this.currentMessages,
      createdAt: existingData?.createdAt || Date.now(),
      updatedAt: Date.now(),
      ...(existingData?.role ? { role: existingData.role } : {}),
      ...(existingData?.initialContext ? { initialContext: existingData.initialContext } : {}),
    };
    await this.favoriteService.addFavorite(
      this.category, this.currentSessionId, data as unknown as Record<string, unknown>,
    );
    await this.sessionIndex?.upsert(this.currentSessionId, data);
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

  private async writeSessionData(sessionId: string, data: ChatSessionData): Promise<void> {
    const updated: ChatSessionData = {
      ...data,
      messages: sessionId === this.currentSessionId ? this.currentMessages : data.messages,
      updatedAt: Date.now(),
    };
    await this.favoriteService.addFavorite(this.category, sessionId, updated as unknown as Record<string, unknown>);
    await this.sessionIndex?.upsert(sessionId, updated);
  }

  /** 把工具本轮读到的资源附件补写进最后一条 user 消息。 */
  async appendAttachmentsToLastUser(attachments: ChatAttachment[], sessionId = this.currentSessionId): Promise<void> {
    return this.messageManager.appendAttachmentsToLastUser(attachments, sessionId);
  }

  /** @deprecated 请使用 updateMessageByTaskId。 */
  async updateLastAssistantMessage(newContent: string): Promise<void> {
    return this.messageManager.updateLastAssistantMessage(newContent);
  }

  async updateMessageByTaskId(taskId: string, newContent: string, taskCompleted?: boolean): Promise<boolean> {
    return this.messageManager.updateMessageByTaskId(taskId, newContent, taskCompleted);
  }

  hasTaskId(taskId: string): boolean {
    return this.messageManager.hasTaskId(taskId);
  }

  async deleteMessage(
    role: ChatMessage['role'], content: string, timestamp?: number, messageId?: string,
  ): Promise<boolean> {
    return this.messageManager.deleteMessage(role, content, timestamp, messageId);
  }

  async setMessageContextLinked(messageId: string, linked: boolean): Promise<boolean> {
    return this.messageManager.setMessageContextLinked(messageId, linked);
  }

  getMessages(): ChatMessage[] {
    return this.messageManager.getMessages();
  }

  async getSessionMessages(sessionId = this.currentSessionId): Promise<ChatMessage[]> {
    return this.messageManager.getSessionMessages(sessionId);
  }

  async resolveAttachmentsForModel(messageIndexes?: readonly number[], sessionId = this.currentSessionId): Promise<ChatMessage[]> {
    return this.messageManager.resolveAttachmentsForModel(messageIndexes, sessionId);
  }

  /** 会话标题与角色由 ChatSessionLifecycleManager 管理。 */
  async setCurrentSessionTitle(title: string, sessionId = this.currentSessionId): Promise<void> {
    return this.sessionLifecycle.setCurrentSessionTitle(title, sessionId);
  }

  async setCurrentSessionRole(role: string): Promise<void> {
    return this.sessionLifecycle.setCurrentSessionRole(role);
  }

  async clearCurrentSession(): Promise<void> {
    return this.sessionLifecycle.clearCurrentSession();
  }

  async deleteSession(sessionId: string): Promise<void> {
    return this.sessionLifecycle.deleteSession(sessionId);
  }

  async clearAll(): Promise<void> {
    return this.sessionLifecycle.clearAll();
  }

  async updateNote(sessionId: string, note: string): Promise<void> {
    return this.sessionLifecycle.updateNote(sessionId, note);
  }

  /** 统计会话数量 */
  async count(): Promise<number> {
    return this.sessionLifecycle.count();
  }
}
