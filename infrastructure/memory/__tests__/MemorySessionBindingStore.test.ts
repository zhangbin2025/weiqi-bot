/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IndexedDBAdapter } from '../../storage/adapters/web/IndexedDBAdapter';
import { MemorySessionBindingStore } from '../MemorySessionBindingStore';

describe('MemorySessionBindingStore', () => {
  let store: MemorySessionBindingStore;
  let now: number;
  beforeEach(async () => {
    now = Date.parse('2026-01-01T00:00:00Z');
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    store = new MemorySessionBindingStore(new IndexedDBAdapter('memory-bindings-test', 'bindings'));
    await store.initialize();
    await store.clearSession('session-a');
    await store.clearSession('session-b');
    await store.clearSession('session-c');
  });
  afterEach(async () => {
    await store.dispose();
    vi.restoreAllMocks();
  });

  it('persists independent bindings per session and supports unbinding one entry', async () => {
    await store.bind('session-a', ['m1', 'm2', 'm1']);
    await store.bind('session-b', ['m2']);
    expect(await store.list('session-a')).toEqual(['m1', 'm2']);
    expect(await store.list('session-b')).toEqual(['m2']);
    await store.unbind('session-a', 'm1');
    expect(await store.list('session-a')).toEqual(['m2']);
    expect(await store.list('session-b')).toEqual(['m2']);
  });

  it('removes empty session binding records', async () => {
    await store.bind('session-a', ['m1']);
    await store.unbind('session-a', 'm1');
    expect(await store.list('session-a')).toEqual([]);
  });

  it('removes a deleted memory ID from every session binding', async () => {
    await store.bind('session-a', ['m1', 'm2']);
    await store.bind('session-b', ['m1']);
    await store.bind('session-c', ['m3', 'm1']);
    await store.removeMemoryId('m1');
    expect(await store.list('session-a')).toEqual(['m2']);
    expect(await store.list('session-b')).toEqual([]);
    expect(await store.list('session-c')).toEqual(['m3']);
  });

  it('lists non-empty bindings ordered by most recently used time', async () => {
    await store.bind('session-a', ['m1']);
    now = Date.parse('2026-01-01T00:00:01Z');
    await store.bind('session-b', ['m2']);
    now = Date.parse('2026-01-01T00:00:02Z');
    await store.bind('session-c', ['m3']);
    now = Date.parse('2026-01-01T00:00:03Z');
    await store.unbind('session-a', 'm0'); // 不存在的 id 不刷新时间
    await store.bind('session-a', ['m4']);

    expect(await store.listRecentBindings()).toEqual([
      { sessionId: 'session-a', memoryIds: ['m1', 'm4'], updatedAt: Date.parse('2026-01-01T00:00:03Z') },
      { sessionId: 'session-c', memoryIds: ['m3'], updatedAt: Date.parse('2026-01-01T00:00:02Z') },
      { sessionId: 'session-b', memoryIds: ['m2'], updatedAt: Date.parse('2026-01-01T00:00:01Z') },
    ]);
  });

  it('filters empty bindings and refreshes time after partial unbind or clear', async () => {
    await store.bind('session-a', ['m1', 'm2']);
    now = Date.parse('2026-01-01T00:00:01Z');
    await store.bind('session-b', ['m3']);
    now = Date.parse('2026-01-01T00:00:02Z');
    await store.unbind('session-a', 'm1');
    expect((await store.listRecentBindings())[0]).toEqual({
      sessionId: 'session-a', memoryIds: ['m2'], updatedAt: Date.parse('2026-01-01T00:00:02Z'),
    });

    await store.unbind('session-a', 'm2');
    expect(await store.listRecentBindings()).toEqual([
      { sessionId: 'session-b', memoryIds: ['m3'], updatedAt: Date.parse('2026-01-01T00:00:01Z') },
    ]);

    await store.clearSession('session-b');
    expect(await store.listRecentBindings()).toEqual([]);
  });
});
