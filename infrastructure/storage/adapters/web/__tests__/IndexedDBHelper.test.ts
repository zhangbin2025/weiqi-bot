/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { IndexedDBAdapter } from '../IndexedDBAdapter';
import { openDatabase } from '../IndexedDBHelper';
import { IndexedDbKvDriver } from '@application/skill/kv/KvDrivers';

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
  it('initializes mini-app stores together before either KV driver keeps a connection', async () => {
    const dbName = `mini-app-init-${Date.now()}-${Math.random()}`;
    let schemaPromise: Promise<void> | null = null;
    const ensureSchema = (): Promise<void> => {
      if (!schemaPromise) {
        schemaPromise = openDatabase(dbName, ['apps', 'data'])
          .then((db) => { db.close(); });
      }
      return schemaPromise;
    };

    const apps = new IndexedDbKvDriver(dbName, 'apps', { beforeInitialize: ensureSchema });
    const data = new IndexedDbKvDriver(dbName, 'data', { beforeInitialize: ensureSchema });

    await Promise.all([
      apps.set('mini-apps.study', { value: { id: 'study' }, updatedAt: 1, size: 13 }),
      data.set('mini-app-data.study.progress', { value: { learned: 1 }, updatedAt: 2, size: 13 }),
    ]);

    expect(await apps.get('mini-apps.study')).toEqual({
      value: { id: 'study' }, updatedAt: 1, size: 13,
    });
    expect(await data.get('mini-app-data.study.progress')).toEqual({
      value: { learned: 1 }, updatedAt: 2, size: 13,
    });
  });

});
