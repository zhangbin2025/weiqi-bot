/**
 * 聊天会话生命周期管理。
 *
 * 负责会话标题、角色、清空、删除、备注和数量统计；
 * 当前会话的内存状态由 ChatHistoryManager 持有，通过窄回调协作。
 */
import type { IFavoriteService } from '../../services/favorite/IFavoriteService';
import { clampTitle } from '../chat/SessionTitle';
import type { ChatAttachmentManager } from './ChatAttachmentManager';
import type { ChatMessage, ChatSession, ChatSessionData } from './ChatHistoryManager';

type CurrentSession = { sessionId: string; messages: ChatMessage[] } | null;

export class ChatSessionLifecycleManager {
  constructor(
    private readonly favoriteService: IFavoriteService,
    private readonly category: string,
    private readonly getAllSessions: () => Promise<ChatSession[]>,
    private readonly getCurrentSession: () => CurrentSession,
    private readonly clearCurrentMessages: () => void,
    private readonly resetCurrentSession: () => void,
    private readonly generateTitle: () => string,
    private readonly attachmentManager: ChatAttachmentManager,
    private readonly onSessionClear?: (sessionId: string) => Promise<void>,
    private readonly onSessionChanged?: (sessionId: string, data: ChatSessionData | null) => Promise<void>,
  ) {}

  private async readSessionData(sessionId: string): Promise<ChatSessionData> {
    const favorite = await this.favoriteService.getFavorite(this.category, sessionId);
    const data = favorite?.data as unknown as ChatSessionData | undefined;
    const current = this.getCurrentSession();
    return data ?? {
      title: '新对话',
      messages: current?.sessionId === sessionId ? current.messages : [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
  }

  private async writeSessionData(sessionId: string, data: ChatSessionData): Promise<void> {
    const current = this.getCurrentSession();
    const updated: ChatSessionData = {
      ...data,
      messages: current?.sessionId === sessionId ? current.messages : data.messages,
      updatedAt: Date.now(),
    };
    await this.favoriteService.addFavorite(this.category, sessionId, updated as unknown as Record<string, unknown>);
    await this.onSessionChanged?.(sessionId, updated);
  }

  private async clearSessionHandoffs(sessionId: string): Promise<void> {
    try {
      await this.onSessionClear?.(sessionId);
    } catch {
      // 会话历史是主操作；临时数据由 TTL 兜底清理。
    }
  }

  async setCurrentSessionTitle(title: string, sessionId: string | null): Promise<void> {
    if (!sessionId) return;
    const current = this.getCurrentSession();
    if (sessionId !== current?.sessionId) {
      const data = await this.readSessionData(sessionId);
      await this.writeSessionData(sessionId, { ...data, title: clampTitle(title) });
      return;
    }
    const existing = await this.favoriteService.getFavorite(this.category, sessionId);
    const existingData = existing?.data as unknown as ChatSessionData | undefined;
    const data: ChatSessionData = {
      title: clampTitle(title),
      messages: current.messages,
      createdAt: existingData?.createdAt || Date.now(),
      // 标题精炼不应改变历史列表排序。
      updatedAt: existingData?.updatedAt ?? Date.now(),
      ...(existingData?.role ? { role: existingData.role } : {}),
      ...(existingData?.initialContext ? { initialContext: existingData.initialContext } : {}),
    };
    await this.favoriteService.addFavorite(this.category, sessionId, data as unknown as Record<string, unknown>);
    await this.onSessionChanged?.(sessionId, data);
  }

  async setCurrentSessionRole(role: string): Promise<void> {
    const current = this.getCurrentSession();
    if (!current) return;
    const existing = await this.favoriteService.getFavorite(this.category, current.sessionId);
    const existingData = existing?.data as unknown as ChatSessionData | undefined;
    const data: ChatSessionData = {
      title: existingData?.title || this.generateTitle(),
      messages: current.messages,
      createdAt: existingData?.createdAt || Date.now(),
      updatedAt: Date.now(),
      role,
      ...(existingData?.initialContext ? { initialContext: existingData.initialContext } : {}),
    };
    await this.favoriteService.addFavorite(this.category, current.sessionId, data as unknown as Record<string, unknown>);
    await this.onSessionChanged?.(current.sessionId, data);
  }

  async clearCurrentSession(): Promise<void> {
    const current = this.getCurrentSession();
    if (!current) return;
    await this.clearSessionHandoffs(current.sessionId);
    const existing = await this.favoriteService.getFavorite(this.category, current.sessionId);
    const existingData = existing?.data as unknown as ChatSessionData | undefined;
    const removedAttachments = current.messages.flatMap((message) => message.attachments ?? []);
    this.clearCurrentMessages();
    const data: ChatSessionData = {
      title: '新对话',
      messages: [],
      createdAt: existingData?.createdAt || Date.now(),
      updatedAt: Date.now(),
      ...(existingData?.role ? { role: existingData.role } : {}),
    };
    await this.favoriteService.addFavorite(this.category, current.sessionId, data as unknown as Record<string, unknown>);
    await this.onSessionChanged?.(current.sessionId, data);
    await this.attachmentManager.collectUnreferencedAttachments(removedAttachments);
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.clearSessionHandoffs(sessionId);
    const favorite = await this.favoriteService.getFavorite(this.category, sessionId);
    const removedAttachments = ((favorite?.data as unknown as ChatSessionData | undefined)?.messages ?? [])
      .flatMap((message) => message.attachments ?? []);
    if (favorite) await this.favoriteService.removeFavorite(favorite.id);
    await this.onSessionChanged?.(sessionId, null);
    await this.attachmentManager.collectUnreferencedAttachments(removedAttachments);
    if (this.getCurrentSession()?.sessionId === sessionId) this.resetCurrentSession();
  }

  async clearAll(): Promise<void> {
    const sessions = await this.getAllSessions();
    const removedAttachments = sessions.flatMap((session) =>
      (session.data.messages ?? []).flatMap((message) => message.attachments ?? []),
    );
    await Promise.all(sessions.map((session) => this.clearSessionHandoffs(session.sessionId)));
    await this.favoriteService.clear(this.category);
    await this.onSessionChanged?.('*', null);
    await this.attachmentManager.collectUnreferencedAttachments(removedAttachments);
    this.resetCurrentSession();
  }

  async updateNote(sessionId: string, note: string): Promise<void> {
    const favorite = await this.favoriteService.getFavorite(this.category, sessionId);
    if (favorite) await this.favoriteService.updateNote(favorite.id, note);
  }

  async count(): Promise<number> {
    return this.favoriteService.count(this.category);
  }
}
