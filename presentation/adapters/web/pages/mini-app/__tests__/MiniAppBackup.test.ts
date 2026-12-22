import 'fake-indexeddb/auto';
import { Blob, File } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KvService } from '../../../../../../application/skill/kv/KvService';
import { KvDomainRegistry } from '../../../../../../application/skill/kv/KvDomains';
import { MemoryKvDriver } from '../../../../../../application/skill/kv/KvDrivers';
import type { KvDomainDescriptor } from '../../../../../../application/skill/kv/KvTypes';
import { MiniAppStore } from '../../../../../../application/mini-app/MiniAppStore';
import type { WebFileExporter } from '../../../../../../infrastructure/utils/export/WebFileExporter';
import { exportMiniAppBackup, importMiniAppBackup } from '../MiniAppBackup';
import { exportMiniAppAudio, restoreMiniAppAudio } from '../MiniAppAudioStore';

const manifest = {
  id: 'backup-app', name: '备份测试', description: '测试', version: '1.0.0', entry: 'index.html',
} as const;

function createStore(): MiniAppStore {
  const domains: KvDomainDescriptor[] = [
    { name: 'mini_apps', summary: 'apps', driver: new MemoryKvDriver({ id: 'apps' }),
      visibility: 'opaque', writableBy: 'host', physicalPrefix: 'apps.' },
    { name: 'mini_app_data', summary: 'app data', driver: new MemoryKvDriver({ id: 'app-data' }),
      visibility: 'opaque', writableBy: 'host', physicalPrefix: 'data.' },
  ];
  return new MiniAppStore(new KvService(new KvDomainRegistry(domains)));
}

afterEach(async () => {
  vi.unstubAllGlobals();
  const request = indexedDB.deleteDatabase('weiqi-miniapp-audio');
  await new Promise<void>((resolve) => {
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
});

describe('MiniAppBackup', () => {
  it('round-trips the app, runtime data and binary recordings', async () => {
    vi.stubGlobal('Blob', Blob);
    const store = createStore();
    const catalogRef = { registryUrl: 'https://assets.example/registry.json', resourceId: 'official-app' };
    await store.save(manifest, { 'index.html': '<h1>Original</h1>', 'app.js': 'window.ready = true;' }, catalogRef);
    await store.setData(manifest.id, 'progress', { learned: [1, 2, 3] });
    await restoreMiniAppAudio(manifest.id, [{
      id: manifest.id + ':1:voice', name: 'lesson', mimeType: 'audio/webm',
      size: 5, durationMs: 1200, createdAt: 1, blob: new Blob(['voice'], { type: 'audio/webm' }),
    }]);

    let exported: unknown;
    const exporter = {
      exportJSON: vi.fn(async (value: unknown) => {
        exported = value;
        return { success: true, path: 'backup.json' };
      }),
    } as unknown as WebFileExporter;
    await exportMiniAppBackup(store, exporter, manifest.id);
    expect(exported).toMatchObject({
      format: 'weiqi-mini-app-backup',
      version: 1,
      app: { manifest, files: { 'index.html': '<h1>Original</h1>', 'app.js': 'window.ready = true;' }, catalogRef },
      data: [{ key: 'progress', value: { learned: [1, 2, 3] } }],
    });

    await store.save(manifest, '<h1>Changed</h1>', { registryUrl: 'https://other.example/registry.json', resourceId: 'other-app' });
    await store.setData(manifest.id, 'progress', { learned: [] });
    await restoreMiniAppAudio(manifest.id, []);
    const file = new File([JSON.stringify(exported)], 'backup.json', { type: 'application/json' });
    await expect(importMiniAppBackup(store, file, () => true)).resolves.toBe(manifest.id);
    expect((await store.get(manifest.id))?.catalogRef).toEqual(catalogRef);
    expect((await store.get(manifest.id))?.files).toEqual({
      'index.html': '<h1>Original</h1>', 'app.js': 'window.ready = true;',
    });
    expect(await store.getData(manifest.id, 'progress')).toEqual({ learned: [1, 2, 3] });
    const recordings = await exportMiniAppAudio(manifest.id);
    expect(recordings).toHaveLength(1);
    expect(await recordings[0]!.blob.text()).toBe('voice');
  });

  it('rejects unsupported backups without changing the installed app', async () => {
    const store = createStore();
    await store.save(manifest, '<h1>Keep</h1>');
    const file = new File([JSON.stringify({ format: 'wrong', version: 1 })], 'bad.json');
    await expect(importMiniAppBackup(store, file, () => true)).rejects.toThrow('格式不受支持');
    expect((await store.get(manifest.id))?.html).toContain('Keep');
  });
});
