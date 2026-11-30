import { describe, expect, it, vi } from 'vitest';
import { ChatHistoryManager, type ChatSessionData } from '../ChatHistoryManager';
import type { ChatAttachment } from '../../chat/ChatAttachment';
import type { ChatAttachmentRef, IChatAttachmentStore } from '../../chat/ChatAttachmentStore';

function fixture() {
  const sessions = new Map<string, { id: string; category: string; key: string; data: ChatSessionData }>();
  const favorite = {
    addFavorite: vi.fn(async (category: string, key: string, data: ChatSessionData) => {
      sessions.set(key, { id: key, category, key, data: structuredClone(data) }); return key;
    }),
    getFavorite: vi.fn(async (_category: string, key: string) => sessions.get(key) ?? null),
    getFavorites: vi.fn(async ({ category }: { category: string }) => [...sessions.values()].filter((s) => s.category === category)),
    removeFavorite: vi.fn(async (id: string) => { sessions.delete(id); }),
    clear: vi.fn(async (category: string) => { for (const [key, value] of sessions) if (value.category === category) sessions.delete(key); }),
    updateNote: vi.fn(), count: vi.fn(async () => sessions.size),
  };
  const bodies = new Map<string, ChatAttachment>();
  let next = 0;
  const removed: string[] = [];
  const store: IChatAttachmentStore = {
    save: vi.fn(async (attachment) => {
      const id = `att-${++next}`; bodies.set(id, attachment);
      return { id, kind: attachment.kind, label: attachment.label, size: 10,
        ...(attachment.kind !== 'pdf-text' ? { mimeType: attachment.mimeType } : {}),
        ...(attachment.kind === 'pdf-text' && attachment.sourceUrl ? { sourceUrl: attachment.sourceUrl } : {}),
      } as ChatAttachmentRef;
    }),
    load: vi.fn(async (ref) => {
      const body = bodies.get(ref.id); if (!body) throw new Error('missing'); return body;
    }),
    delete: vi.fn(async (ref) => { removed.push(ref.id); bodies.delete(ref.id); }),
  };
  const history = new ChatHistoryManager(favorite as never, 'attachment-test', undefined, store);
  return { history, sessions, store, removed, bodies, favorite };
}

const image: ChatAttachment = { kind: 'image', mimeType: 'image/png', dataUri: 'data:image/png;base64,AAAA', label: 'board.png' };

describe('ChatHistoryManager 附件引用', () => {
  it('会话只持久化附件引用，请求边界再恢复本体', async () => {
    const { history, sessions, store } = fixture();
    const sessionId = await history.createSession();
    await history.addMessage({ role: 'user', content: '分析棋盘', attachments: [image] });
    const persisted = sessions.get(sessionId)!.data.messages[0]!.attachments![0]!;
    expect(persisted).toMatchObject({ id: 'att-1', kind: 'image', label: 'board.png' });
    expect(JSON.stringify(persisted)).not.toContain('base64');
    expect(await history.resolveAttachmentsForModel()).toMatchObject([{ attachments: [image] }]);
    expect(store.load).toHaveBeenCalledTimes(1);
  });

  it('只解析本轮上下文窗口内指定消息的附件引用', async () => {
    const { history, store } = fixture();
    await history.createSession();
    await history.addMessage({ role: 'user', content: '较早图片', attachments: [image] });
    await history.addMessage({ role: 'user', content: '当前图片', attachments: [image] });
    await history.resolveAttachmentsForModel([1]);
    expect(store.load).toHaveBeenCalledTimes(1);
    expect(store.load).toHaveBeenCalledWith(expect.objectContaining({ id: 'att-2' }));
  });

  it('加载旧会话时惰性迁移内嵌附件，迁移后持久化不再含本体', async () => {
    const { history, sessions } = fixture();
    sessions.set('legacy', { id: 'legacy', category: 'attachment-test', key: 'legacy', data: {
      title: '旧会话', messages: [{ role: 'user', content: '看图', timestamp: 1, attachments: [image] }],
      createdAt: 1, updatedAt: 1,
    } });
    await history.loadSession('legacy');
    const persisted = sessions.get('legacy')!.data.messages[0]!.attachments![0]!;
    expect(persisted).toMatchObject({ id: 'att-1' });
    expect(JSON.stringify(persisted)).not.toContain('dataUri');
  });

  it('迁移持久化失败时恢复旧消息并清理新写入的孤儿附件', async () => {
    const { history, sessions, favorite, removed } = fixture();
    sessions.set('legacy-failure', { id: 'legacy-failure', category: 'attachment-test', key: 'legacy-failure', data: {
      title: '旧会话', messages: [{ role: 'user', content: '看图', timestamp: 1, attachments: [image] }],
      createdAt: 1, updatedAt: 1,
    } });
    favorite.addFavorite.mockRejectedValueOnce(new Error('save failed'));
    await expect(history.loadSession('legacy-failure')).rejects.toThrow('save failed');
    expect(history.getMessages()[0]!.attachments?.[0]).toEqual(image);
    expect(removed).toEqual(['att-1']);
  });

  it('清空当前会话、删除会话和清空全部会话都会回收无引用附件', async () => {
    const first = fixture();
    await first.history.createSession();
    await first.history.addMessage({ role: 'user', content: '清空', attachments: [image] });
    await first.history.clearCurrentSession();
    expect(first.removed).toEqual(['att-1']);

    const second = fixture();
    const sessionId = await second.history.createSession();
    await second.history.addMessage({ role: 'user', content: '删除', attachments: [image] });
    await second.history.deleteSession(sessionId);
    expect(second.removed).toEqual(['att-1']);

    const third = fixture();
    await third.history.createSession();
    await third.history.addMessage({ role: 'user', content: '全部清空', attachments: [image] });
    await third.history.clearAll();
    expect(third.removed).toEqual(['att-1']);
  });

  it('消息保存失败时回收已经写入的附件本体', async () => {
    const { history, favorite, removed } = fixture();
    await history.createSession();
    favorite.addFavorite.mockRejectedValueOnce(new Error('save failed'));
    await expect(history.addMessage({ role: 'user', content: '保存失败', attachments: [image] }))
      .rejects.toThrow('save failed');
    expect(history.getMessages()).toHaveLength(0);
    expect(removed).toEqual(['att-1']);
  });

  it('删除消息时保留仍被其他消息引用的同一附件', async () => {
    const { history, sessions, removed, bodies } = fixture();
    const sharedRef: ChatAttachmentRef = { id: 'shared', kind: 'image', label: 'shared.png', mimeType: 'image/png', size: 4 };
    bodies.set('shared', image);
    sessions.set('shared-session', { id: 'shared-session', category: 'attachment-test', key: 'shared-session', data: {
      title: '共享附件', messages: [
        { role: 'user', content: '第一条', timestamp: 1, attachments: [sharedRef] },
        { role: 'user', content: '第二条', timestamp: 2, attachments: [sharedRef] },
      ], createdAt: 1, updatedAt: 2,
    } });
    await history.loadSession('shared-session');
    await history.deleteMessage('user', '第一条');
    expect(removed).toEqual([]);
    await history.deleteMessage('user', '第二条');
    expect(removed).toEqual(['shared']);
  });
});
