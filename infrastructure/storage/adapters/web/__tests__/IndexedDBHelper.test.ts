/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { IndexedDBAdapter } from '../IndexedDBAdapter';
import { openDatabase } from '../IndexedDBHelper';

describe('IndexedDBHelper', () => {
  it('creates all stores before adapters retain connections to the same database', async () => {
    const dbName = `chat-init-${Date.now()}-${Math.random()}`;
    const schemaDb = await openDatabase(dbName, ['favorites', 'chat-session-index']);
    const schemaVersion = schemaDb.version;
    expect(schemaDb.objectStoreNames.contains('favorites')).toBe(true);
    expect(schemaDb.objectStoreNames.contains('chat-session-index')).toBe(true);
    schemaDb.close();

    const favorites = new IndexedDBAdapter<{ id: string; value: string }>(dbName, 'favorites');
    const index = new IndexedDBAdapter<{ id: string; value: string }>(dbName, 'chat-session-index');
    await Promise.all([favorites.initialize(), index.initialize()]);

    // Initializing the second adapter must not upgrade the schema and close the first connection.
    const checkDb = await openDatabase(dbName, ['favorites', 'chat-session-index']);
    expect(checkDb.version).toBe(schemaVersion);
    checkDb.close();

    await favorites.insert({ id: 'favorite-1', value: 'empty-client' });
    await index.insert({ id: 'session-1', value: 'summary' });
    expect(await favorites.findById('favorite-1')).toEqual({ id: 'favorite-1', value: 'empty-client' });
    expect(await index.findById('session-1')).toEqual({ id: 'session-1', value: 'summary' });

    await Promise.all([favorites.destroy(), index.destroy()]);
  });
});
