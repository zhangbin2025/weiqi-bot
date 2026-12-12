/**
 * 聊天附件生命周期管理。
 *
 * 负责附件本体存储、引用解析、旧会话迁移和孤立附件回收；
 * 会话消息仍由 ChatHistoryManager 持有并负责持久化。
 */
import type { ChatAttachment } from '../chat/ChatAttachment';
import {
  isChatAttachmentRef, type ChatAttachmentEntry, type ChatAttachmentRef, type IChatAttachmentStore,
} from '../chat/ChatAttachmentStore';
import type { ChatMessage, ChatSession } from './ChatHistoryManager';

export class ChatAttachmentManager {
  constructor(
    private readonly attachmentStore: IChatAttachmentStore | undefined,
    private readonly getAllSessions: () => Promise<ChatSession[]>,
  ) {}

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

  async migrateLegacyAttachments(
    messages: ChatMessage[],
    persist: (messages: ChatMessage[]) => Promise<void>,
  ): Promise<ChatMessage[]> {
    if (!this.attachmentStore) return;
    let changed = false;
    const migrated: ChatMessage[] = [];
    for (const message of messages) {
      const next = await this.storeMessageAttachments(message);
      migrated.push(next);
      if (next !== message) changed = true;
    }
    if (changed) {
      const previous = messages;
      messages = migrated;
      try {
        await persist(migrated);
      } catch (error) {
        messages = previous;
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
}
