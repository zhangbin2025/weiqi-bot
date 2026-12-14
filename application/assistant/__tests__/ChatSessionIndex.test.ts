import { describe, expect, it } from 'vitest';
import { InMemoryDocumentStorage } from '../../../infrastructure/storage/adapters/common/InMemoryDocumentStorage';
import { ChatSessionIndex, type ChatSessionSummary } from '../ChatSessionIndex';

describe('ChatSessionIndex', () => {
  it('stores lightweight summaries and returns newest pages first', async () => {
    const storage = new InMemoryDocumentStorage<ChatSessionSummary>();
    const index = new ChatSessionIndex(storage);

    await index.upsert('session-old', { title: '旧会话', updatedAt: 10 });
    await index.upsert('session-new', { title: '新会话', updatedAt: 20, role: 'chat' });

    expect(await index.count()).toBe(2);
    expect(await index.list(0, 1)).toEqual([{
      id: 'session-new',
      sessionId: 'session-new',
      title: '新会话',
      updatedAt: 20,
      role: 'chat',
    }]);
    expect(await index.list(1, 1)).toEqual([{
      id: 'session-old',
      sessionId: 'session-old',
      title: '旧会话',
      updatedAt: 10,
    }]);
  });

  it('updates, removes and clears summaries', async () => {
    const storage = new InMemoryDocumentStorage<ChatSessionSummary>();
    const index = new ChatSessionIndex(storage);

    await index.upsert('session-1', { title: '旧标题', updatedAt: 10 });
    await index.upsert('session-1', { title: '新标题', updatedAt: 30, role: 'plugin' });
    expect(await index.list()).toMatchObject([{ title: '新标题', updatedAt: 30, role: 'plugin' }]);

    await index.remove('session-1');
    expect(await index.count()).toBe(0);

    await index.upsert('session-2', { title: '待清空', updatedAt: 40 });
    await index.clear();
    expect(await index.count()).toBe(0);
  });
});
