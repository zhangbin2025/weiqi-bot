import { IndexedDBAdapter } from '../storage/adapters/web/IndexedDBAdapter';

interface SessionMemoryBindings {
  id: string;
  memoryIds: string[];
  updatedAt: number;
}

/** 会话与记忆条目的持久化关联；解绑只修改关联，不触碰记忆正文。 */
export class MemorySessionBindingStore {
  private readonly storage: IndexedDBAdapter<SessionMemoryBindings>;

  constructor(storage?: IndexedDBAdapter<SessionMemoryBindings>) {
    this.storage = storage ?? new IndexedDBAdapter<SessionMemoryBindings>('weiqi-memory-session-bindings', 'bindings');
  }

  initialize(): Promise<void> { return this.storage.initialize(); }

  async list(sessionId: string): Promise<string[]> {
    return (await this.storage.findById(sessionId))?.memoryIds ?? [];
  }

  /** 按最近使用时间从新到旧返回非空绑定记录，供「最近使用」标签页只读展示。 */
  async listRecentBindings(): Promise<Array<{ sessionId: string; memoryIds: string[]; updatedAt: number }>> {
    const records = await this.storage.find({ orderBy: 'updatedAt', orderDirection: 'desc' });
    return records
      .filter((record) => Array.isArray(record.memoryIds) && record.memoryIds.length > 0)
      .map(({ id, memoryIds, updatedAt }) => ({ sessionId: id, memoryIds: [...memoryIds], updatedAt }));
  }

  async bind(sessionId: string, memoryIds: readonly string[]): Promise<void> {
    if (!sessionId) throw new Error('会话 ID 不能为空');
    if (!memoryIds.length) return;
    const existing = await this.storage.findById(sessionId);
    const next: SessionMemoryBindings = {
      id: sessionId,
      memoryIds: [...new Set([...(existing?.memoryIds ?? []), ...memoryIds])],
      updatedAt: Date.now(),
    };
    if (existing) await this.storage.update(sessionId, next);
    else await this.storage.insert(next);
  }

  async clearSession(sessionId: string): Promise<void> {
    await this.storage.delete(sessionId);
  }

  /** 从所有会话绑定中清除已删除的记忆 ID。 */
  async removeMemoryId(memoryId: string): Promise<void> {
    const records = await this.storage.find();
    await Promise.all(records.map(async (record) => {
      if (!record.memoryIds.includes(memoryId)) return;
      const memoryIds = record.memoryIds.filter((id) => id !== memoryId);
      if (memoryIds.length) await this.storage.update(record.id, { memoryIds, updatedAt: Date.now() });
      else await this.storage.delete(record.id);
    }));
  }

  async unbind(sessionId: string, memoryId: string): Promise<void> {
    const existing = await this.storage.findById(sessionId);
    if (!existing) return;
    const memoryIds = existing.memoryIds.filter((id) => id !== memoryId);
    if (memoryIds.length) await this.storage.update(sessionId, { memoryIds, updatedAt: Date.now() });
    else await this.storage.delete(sessionId);
  }

  async dispose(): Promise<void> { await this.storage.destroy(); }
}
