/**
 * 聊天消息历史管理。
 *
 * 负责消息增删改查及消息附件的写入/解析；会话状态和持久化由宿主提供。
 */
import type { ChatAttachment } from '../chat/ChatAttachment';
import type { ChatAttachmentManager } from './ChatAttachmentManager';
import type { ChatMessage, ChatSessionData } from './ChatHistoryManager';

export class ChatMessageManager {
  constructor(
    private readonly getCurrentSessionId: () => string | null,
    private readonly getCurrentMessages: () => ChatMessage[],
    private readonly loadSessionMessages: (sessionId?: string | null) => Promise<ChatMessage[]>,
    private readonly createSession: () => Promise<string>,
    private readonly readSessionData: (sessionId: string) => Promise<ChatSessionData>,
    private readonly writeSessionData: (sessionId: string, data: ChatSessionData) => Promise<void>,
    private readonly saveCurrentSession: () => Promise<void>,
    private readonly attachmentManager: ChatAttachmentManager,
  ) {}

  async addMessage(message: Omit<ChatMessage, 'timestamp'>, requestedSessionId = this.getCurrentSessionId()): Promise<ChatMessage> {
    let sessionId = requestedSessionId;
    if (!sessionId) sessionId = await this.createSession();
    const storedMessage = await this.attachmentManager.storeMessageAttachments(message);
    const fullMessage: ChatMessage = {
      ...storedMessage,
      messageId: storedMessage.messageId ?? `msg:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      timestamp: Date.now(),
    };
    if (sessionId === this.getCurrentSessionId()) {
      const messages = this.getCurrentMessages();
      messages.push(fullMessage);
      try {
        await this.saveCurrentSession();
      } catch (error) {
        messages.pop();
        await this.attachmentManager.collectUnreferencedAttachments(fullMessage.attachments ?? []);
        throw error;
      }
      return fullMessage;
    }
    const current = await this.readSessionData(sessionId);
    try {
      await this.writeSessionData(sessionId, { ...current, messages: [...(current.messages ?? []), fullMessage] });
    } catch (error) {
      await this.attachmentManager.collectUnreferencedAttachments(fullMessage.attachments ?? []);
      throw error;
    }
    return fullMessage;
  }

  async appendAttachmentsToLastUser(attachments: ChatAttachment[], sessionId = this.getCurrentSessionId()): Promise<void> {
    if (!sessionId || attachments.length === 0) return;
    const current = sessionId === this.getCurrentSessionId() ? null : await this.readSessionData(sessionId);
    const messages = current ? (current.messages ?? []) : this.getCurrentMessages();
    const target = [...messages].reverse().find((message) => message.role === 'user');
    if (!target) return;
    const storedAttachments = await this.attachmentManager.storeAttachments(attachments);
    const existing = target.attachments ?? [];
    target.attachments = [...existing, ...storedAttachments];
    try {
      if (current) await this.writeSessionData(sessionId, { ...current, messages });
      else await this.saveCurrentSession();
    } catch (error) {
      target.attachments = existing;
      await this.attachmentManager.collectUnreferencedAttachments(storedAttachments);
      throw error;
    }
  }

  async updateLastAssistantMessage(newContent: string): Promise<void> {
    const sessionId = this.getCurrentSessionId();
    const messages = this.getCurrentMessages();
    if (!sessionId || messages.length === 0) return;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]!.role === 'assistant') {
        messages[i]!.content = newContent;
        messages[i]!.timestamp = Date.now();
        break;
      }
    }
    await this.saveCurrentSession();
  }

  async updateMessageByTaskId(taskId: string, newContent: string, taskCompleted?: boolean): Promise<boolean> {
    if (!this.getCurrentSessionId()) return false;
    const messages = this.getCurrentMessages();
    const target = messages.find((message) => message.taskId === taskId);
    if (!target) return false;
    target.content = newContent;
    if (taskCompleted !== undefined) target.taskCompleted = taskCompleted;
    await this.saveCurrentSession();
    return true;
  }

  hasTaskId(taskId: string): boolean {
    return Boolean(this.getCurrentSessionId()) && this.getCurrentMessages().some((message) => message.taskId === taskId);
  }

  async setMessageContextLinked(messageId: string, linked: boolean): Promise<boolean> {
    if (!this.getCurrentSessionId()) return false;
    const target = this.getCurrentMessages().find((message) => message.messageId === messageId);
    if (!target?.displayMarkdown) return false;
    const previous = target.contextLinked;
    if (linked) target.contextLinked = true;
    else delete target.contextLinked;
    try {
      await this.saveCurrentSession();
      return true;
    } catch (error) {
      if (previous === undefined) delete target.contextLinked;
      else target.contextLinked = previous;
      throw error;
    }
  }

  async deleteMessage(
    role: ChatMessage['role'], content: string, timestamp?: number, messageId?: string,
  ): Promise<boolean> {
    if (!this.getCurrentSessionId()) return false;
    const messages = this.getCurrentMessages();
    let index = -1;
    if (messageId) {
      index = messages.findIndex((message) => message.messageId === messageId);
    } else if (timestamp !== undefined) {
      index = messages.findIndex((message) => message.role === role
        && message.content === content && message.timestamp === timestamp);
    } else {
      for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (message?.role === role && message.content === content) { index = i; break; }
      }
    }
    if (index < 0) return false;
    const removed = messages.splice(index, 1)[0];
    await this.saveCurrentSession();
    await this.attachmentManager.collectUnreferencedAttachments(removed?.attachments ?? []);
    return true;
  }

  getMessages(): ChatMessage[] {
    return this.getCurrentMessages();
  }

  async getSessionMessages(sessionId = this.getCurrentSessionId()): Promise<ChatMessage[]> {
    return this.getSessionMessagesFromStore(sessionId);
  }

  private async getSessionMessagesFromStore(sessionId?: string | null): Promise<ChatMessage[]> {
    return sessionId ? this.loadSessionMessages(sessionId) : [];
  }

  async resolveAttachmentsForModel(messageIndexes?: readonly number[], sessionId = this.getCurrentSessionId()): Promise<ChatMessage[]> {
    const messages = await this.getSessionMessagesFromStore(sessionId);
    return this.attachmentManager.resolveAttachmentsForModel(messages, messageIndexes);
  }
}
