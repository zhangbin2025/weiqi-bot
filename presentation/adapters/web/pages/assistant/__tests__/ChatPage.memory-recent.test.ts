import { describe, expect, it, vi } from 'vitest';
import { ChatMemoryController } from '../chat-page/ChatMemoryController';
import type { MemoryPlugin } from '../../../../../../application/memory/MemoryPlugin';
import type { ChatHistoryManager } from '../../../../../../application/assistant/ChatHistoryManager';
import type { MemorySessionBindingStore } from '../../../../../../infrastructure/memory/MemorySessionBindingStore';
import type { ChatUseCase } from '../../../../../../application/chat/ChatUseCase';
import type { WebDialog } from '../../../components/Dialog';
import type { WebFileExporter } from '../../../../../../infrastructure/utils/export/WebFileExporter';

const makeEntry = (id: string) => ({
  id,
  title: `标题 ${id}`,
  summary: `摘要 ${id}`,
  content: `正文 ${id}`,
  characterCount: 10,
});

const makeController = (options: {
  bindings: Array<{ sessionId: string; memoryIds: string[]; updatedAt: number }>;
  sessions: string[];
  entries: ReturnType<typeof makeEntry>[];
  bound?: string[];
}) => {
  const memory = {
    read: vi.fn(async () => '已读取记忆'),
    listEntries: vi.fn(async () => options.entries),
  } as unknown as MemoryPlugin;
  const bindings = {
    listRecentBindings: vi.fn(async () => options.bindings),
    list: vi.fn(async (sessionId: string) => sessionId === 'current' ? options.bound ?? [] : []),
    bind: vi.fn(async () => undefined),
  } as unknown as MemorySessionBindingStore;
  const history = {
    getAllSessions: vi.fn(async () => options.sessions.map((sessionId) => ({
      sessionId,
      data: { title: `会话 ${sessionId}` },
    }))),
  } as unknown as ChatHistoryManager;
  const controller = new ChatMemoryController({
    getMemoryPlugin: () => memory,
    getMemoryBindings: () => bindings,
    getHistory: () => history,
    isSessionListView: () => false,
    getUseCase: () => ({} as ChatUseCase),
    dialog: {} as WebDialog,
    exporter: {} as WebFileExporter,
    formatTime: (timestamp) => String(timestamp),
    escapeHtml: (value) => value,
  });
  return { controller, memory, bindings };
};

describe('ChatMemoryController memory entries', () => {
  it('defaults to bound tab when the current session has bindings, otherwise recent tab', () => {
    const { controller } = makeController({ bindings: [], sessions: [], entries: [] });
    expect(controller.defaultMemoryTab(2)).toBe('bound');
    expect(controller.defaultMemoryTab(0)).toBe('recent');
  });

  it('lists recent memories from newest to oldest and skips current/deleted sessions, invalid and bound ids', async () => {
    const { controller } = makeController({
      bindings: [
        { sessionId: 'newest', memoryIds: ['m-new', 'm-shared'], updatedAt: 300 },
        { sessionId: 'current', memoryIds: ['m-current'], updatedAt: 999 },
        { sessionId: 'deleted', memoryIds: ['m-deleted'], updatedAt: 250 },
        { sessionId: 'older', memoryIds: ['m-old', 'm-shared', 'm-missing', 'm-bound'], updatedAt: 200 },
      ],
      sessions: ['current', 'newest', 'older'],
      entries: ['m-new', 'm-shared', 'm-current', 'm-deleted', 'm-old', 'm-bound'].map(makeEntry),
      bound: ['m-bound'],
    });
    const recent = await controller.recentMemoryEntries('current');
    expect(recent.map(({ id, sourceTitle, updatedAt }) => ({ id, sourceTitle, updatedAt }))).toEqual([
      { id: 'm-new', sourceTitle: '会话 newest', updatedAt: 300 },
      { id: 'm-shared', sourceTitle: '会话 newest', updatedAt: 300 },
      { id: 'm-old', sourceTitle: '会话 older', updatedAt: 200 },
      { id: 'm-bound', sourceTitle: '会话 older', updatedAt: 200 },
    ]);
  });

  it('loads project and note content while returning tool module IDs separately', async () => {
    const memory = {
      readEntries: vi.fn(async () => [
        { ...makeEntry('tool'), kind: 'tool-module', moduleId: 'github' },
        { ...makeEntry('project'), kind: 'project', content: '项目背景' },
        { ...makeEntry('note'), kind: 'note', content: '手动附加的普通记忆' },
      ]),
    } as unknown as MemoryPlugin;
    const bindings = { list: vi.fn(async () => ['tool', 'project', 'note']) } as unknown as MemorySessionBindingStore;
    const controller = new ChatMemoryController({
      getMemoryPlugin: () => memory,
      getMemoryBindings: () => bindings,
      getHistory: () => ({} as ChatHistoryManager),
      isSessionListView: () => false,
      getUseCase: () => ({} as ChatUseCase),
      dialog: {} as WebDialog,
      exporter: {} as WebFileExporter,
      formatTime: String,
      escapeHtml: (value) => value,
    });

    await expect(controller.loadBoundMemoryContext('session-a')).resolves.toEqual({
      projectContext: '项目背景\n\n手动附加的普通记忆',
      toolModules: ['github'],
    });
  });

  it('writes structured tool and project knowledge to the shared library and binds it to the source session', async () => {
    const memory = {
      writeEntry: vi.fn(async (entry: { kind: string; moduleId?: string }) => ({
        ...entry,
        id: entry.kind === 'tool-module' ? 'tool-github' : 'project-entry',
        title: entry.kind,
        summary: '',
        content: '',
        characterCount: 0,
        kind: entry.kind,
      })),
    } as unknown as MemoryPlugin;
    const bindings = { bind: vi.fn(async () => undefined) } as unknown as MemorySessionBindingStore;
    const controller = new ChatMemoryController({
      getMemoryPlugin: () => memory,
      getMemoryBindings: () => bindings,
      getHistory: () => ({} as ChatHistoryManager),
      isSessionListView: () => false,
      getUseCase: () => ({} as ChatUseCase),
      dialog: {} as WebDialog,
      exporter: {} as WebFileExporter,
      formatTime: String,
      escapeHtml: (value) => value,
    });

    await controller.saveTraceKnowledge('session-a', ['github', 'github'], {
      title: '项目架构',
      summary: '模块化开发约束',
      content: '项目采用清晰的模块边界。',
    });

    expect(memory.writeEntry).toHaveBeenCalledTimes(2);
    expect(memory.writeEntry).toHaveBeenNthCalledWith(1, expect.objectContaining({
      kind: 'tool-module', moduleId: 'github', sourceSessionId: 'session-a',
    }));
    expect(memory.writeEntry).toHaveBeenNthCalledWith(2, expect.objectContaining({
      kind: 'project', sourceSessionId: 'session-a', title: '项目架构',
    }));
    expect(bindings.bind).toHaveBeenCalledWith('session-a', ['tool-github', 'project-entry']);
  });

  it('returns an empty list when no other valid session has usable memories', async () => {
    const { controller } = makeController({
      bindings: [
        { sessionId: 'current', memoryIds: ['m1'], updatedAt: 300 },
        { sessionId: 'deleted', memoryIds: ['m2'], updatedAt: 200 },
        { sessionId: 'other', memoryIds: ['m-missing'], updatedAt: 100 },
      ],
      sessions: ['current', 'other'],
      entries: ['m1', 'm2'].map(makeEntry),
    });
    expect(await controller.recentMemoryEntries('current')).toEqual([]);
  });

  it('queries the latest persisted entries including bound memories', async () => {
    const entries = [makeEntry('old'), makeEntry('bound')];
    const { controller, memory } = makeController({ bindings: [], sessions: [], entries });
    const first = await controller.searchMemoryEntries('new', new Set());
    expect(first.matches).toEqual([]);

    entries.push(makeEntry('new'));
    const second = await controller.searchMemoryEntries('new', new Set());
    expect(second.matches.map((entry) => entry.id)).toEqual(['new']);
    expect(second.entries.map((entry) => entry.id)).toContain('bound');
    expect(memory.listEntries).toHaveBeenCalledTimes(2);
  });

  it('lists every memory entry when searching with * and respects excluded ids', async () => {
    const entries = Array.from({ length: 15 }, (_, index) => makeEntry(`memory-${index + 1}`));
    const { controller } = makeController({ bindings: [], sessions: [], entries });

    const all = await controller.searchMemoryEntries('*', new Set());
    expect(all.matches).toHaveLength(15);
    expect(all.matches.map((entry) => entry.id)).toEqual(entries.map((entry) => entry.id));

    const excluding = await controller.searchMemoryEntries('*', new Set(['memory-2']));
    expect(excluding.matches).toHaveLength(14);
    expect(excluding.matches.some((entry) => entry.id === 'memory-2')).toBe(false);
  });

  it('binds only entries matched by an explicit memory read, and binds all entries for *', async () => {
    const entries = [
      { ...makeEntry('title-match'), title: 'Alpha project' },
      { ...makeEntry('body-match'), content: 'Contains Alpha details' },
      { ...makeEntry('unmatched'), title: 'Beta project', content: 'Other content' },
    ];
    const { controller, bindings } = makeController({ bindings: [], sessions: [], entries });
    const kit = controller.createSessionMemoryToolKit('session-1');

    await kit.executors.memory_read?.(JSON.stringify({ query: 'Alpha' }));
    expect(bindings.bind).toHaveBeenNthCalledWith(1, 'session-1', ['title-match', 'body-match']);

    await kit.executors.memory_read?.(JSON.stringify({ query: '*' }));
    expect(bindings.bind).toHaveBeenNthCalledWith(2, 'session-1', ['title-match', 'body-match', 'unmatched']);
  });
});
