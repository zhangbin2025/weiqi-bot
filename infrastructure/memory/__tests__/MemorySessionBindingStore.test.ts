/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IndexedDBAdapter } from '../../storage/adapters/web/IndexedDBAdapter';
import { MemorySessionBindingStore } from '../MemorySessionBindingStore';

describe('MemorySessionBindingStore', () => {
  let store: MemorySessionBindingStore;
  beforeEach(async () => {
    store = new MemorySessionBindingStore(new IndexedDBAdapter('memory-bindings-test', 'bindings'));
    await store.initialize();
    await store.clearSession('session-a');
    await store.clearSession('session-b');
  });
  afterEach(async () => { await store.dispose(); });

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
});
