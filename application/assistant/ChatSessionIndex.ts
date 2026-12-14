import type { IDocumentStorage } from '../../infrastructure/storage/interfaces/IDocumentStorage';
import type { ChatSessionData } from './ChatHistoryManager';

export interface ChatSessionSummary {
  id: string;
  sessionId: string;
  title: string;
  updatedAt: number;
  role?: string;
}

/** 小型会话索引：列表查询不再读取包含完整 messages 的 favorites 记录。 */
export class ChatSessionIndex {
  constructor(private readonly storage: IDocumentStorage<ChatSessionSummary>) {}

  async list(offset = 0, limit = 30): Promise<ChatSessionSummary[]> {
    return this.storage.find({ orderBy: 'updatedAt', orderDirection: 'desc', offset, limit });
  }

  async count(): Promise<number> {
    return this.storage.count();
  }

  async upsert(sessionId: string, data: Pick<ChatSessionData, 'title' | 'updatedAt' | 'role'>): Promise<void> {
    const current = await this.storage.findById(sessionId);
    const summary: ChatSessionSummary = {
      id: sessionId,
      sessionId,
      title: data.title || '新对话',
      updatedAt: data.updatedAt,
      ...(data.role ? { role: data.role } : {}),
    };
    if (current) await this.storage.update(sessionId, summary);
    else await this.storage.insert(summary);
  }

  async remove(sessionId: string): Promise<void> {
    await this.storage.delete(sessionId);
  }

  async clear(): Promise<void> {
    await this.storage.clear();
  }
}
