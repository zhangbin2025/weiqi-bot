import { describe, expect, it, vi } from 'vitest';
import { ChatPage } from '../ChatPage';

type RecentPage = ChatPage & {
  memoryPlugin: { listEntries(): Promise<Array<{ id: string; title: string; summary: string; content: string; characterCount: number }>> };
  memoryBindings: {
    listRecentBindings(): Promise<Array<{ sessionId: string; memoryIds: string[]; updatedAt: number }>>;
    list(sessionId: string): Promise<string[]>;
  };
  history: { getAllSessions(): Promise<Array<{ sessionId: string; data: { title: string } }>> };
};

const makeEntry = (id: string) => ({ id, title: `标题 ${id}`, summary: `摘要 ${id}`, content: `正文 ${id}`, characterCount: 10 });

const makePage = (options: {
  bindings: Array<{ sessionId: string; memoryIds: string[]; updatedAt: number }>;
  sessions: string[];
  entries: string[];
  bound?: string[];
}): RecentPage => {
  const page = Object.create(ChatPage.prototype) as RecentPage;
  page.memoryPlugin = { listEntries: async () => options.entries.map(makeEntry) };
  page.memoryBindings = {
    listRecentBindings: async () => options.bindings,
    list: async (sessionId) => sessionId === 'current' ? options.bound ?? [] : [],
  };
  page.history = {
    getAllSessions: async () => options.sessions.map((sessionId) => ({ sessionId, data: { title: `会话 ${sessionId}` } })),
  };
  return page;
};

describe('ChatPage memory recent tab', () => {
  it('defaults to bound tab when the current session has bindings, otherwise recent tab', () => {
    const page = Object.create(ChatPage.prototype) as ChatPage & { defaultMemoryTab(count: number): string };
    expect(page.defaultMemoryTab(2)).toBe('bound');
    expect(page.defaultMemoryTab(0)).toBe('recent');
  });

  it('lists recent memories from newest to oldest and skips current/deleted sessions, invalid and bound ids', async () => {
    const page = makePage({
      bindings: [
        { sessionId: 'newest', memoryIds: ['m-new', 'm-shared'], updatedAt: 300 },
        { sessionId: 'current', memoryIds: ['m-current'], updatedAt: 999 },
        { sessionId: 'deleted', memoryIds: ['m-deleted'], updatedAt: 250 },
        { sessionId: 'older', memoryIds: ['m-old', 'm-shared', 'm-missing', 'm-bound'], updatedAt: 200 },
      ],
      sessions: ['current', 'newest', 'older'],
      entries: ['m-new', 'm-shared', 'm-current', 'm-deleted', 'm-old', 'm-bound'],
      bound: ['m-bound'],
    });
    const recent = await (page as unknown as { recentMemoryEntries(sessionId: string): Promise<Array<{ id: string; sourceTitle: string; updatedAt: number }>> }).recentMemoryEntries('current');
    expect(recent.map(({ id, sourceTitle, updatedAt }) => ({ id, sourceTitle, updatedAt }))).toEqual([
      { id: 'm-new', sourceTitle: '会话 newest', updatedAt: 300 },
      { id: 'm-shared', sourceTitle: '会话 newest', updatedAt: 300 },
      { id: 'm-old', sourceTitle: '会话 older', updatedAt: 200 },
      { id: 'm-bound', sourceTitle: '会话 older', updatedAt: 200 },
    ]);
  });

  it('returns an empty list when no other valid session has usable memories', async () => {
    const page = makePage({
      bindings: [
        { sessionId: 'current', memoryIds: ['m1'], updatedAt: 300 },
        { sessionId: 'deleted', memoryIds: ['m2'], updatedAt: 200 },
        { sessionId: 'other', memoryIds: ['m-missing'], updatedAt: 100 },
      ],
      sessions: ['current', 'other'],
      entries: ['m1', 'm2'],
    });
    const recent = await (page as unknown as { recentMemoryEntries(sessionId: string): Promise<unknown[]> }).recentMemoryEntries('current');
    expect(recent).toEqual([]);
  });

  it('queries the latest persisted entries including bound memories', async () => {
    let entries = [makeEntry('old'), makeEntry('bound')];
    const listEntries = vi.fn(async () => entries);
    const page = Object.create(ChatPage.prototype) as ChatPage & {
      memoryPlugin: { listEntries: typeof listEntries };
      searchMemoryEntries(query: string, excludedIds: ReadonlySet<string>): Promise<{ entries: ReturnType<typeof makeEntry>[]; matches: ReturnType<typeof makeEntry>[] }>;
    };
    page.memoryPlugin = { listEntries };

    const first = await page.searchMemoryEntries('new', new Set());
    expect(first.matches).toEqual([]);

    entries = [...entries, makeEntry('new')];
    const second = await page.searchMemoryEntries('new', new Set());
    expect(second.matches.map((entry) => entry.id)).toEqual(['new']);
    expect(second.entries.map((entry) => entry.id)).toContain('bound');
    expect(listEntries).toHaveBeenCalledTimes(2);
  });
});
