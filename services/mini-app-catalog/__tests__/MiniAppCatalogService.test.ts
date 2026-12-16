import { describe, expect, it, vi } from 'vitest';
import { KvService } from '@application/skill/kv/KvService';
import { KvDomainRegistry } from '@application/skill/kv/KvDomains';
import { MemoryKvDriver } from '@application/skill/kv/KvDrivers';
import type { KvDomainDescriptor } from '@application/skill/kv/KvTypes';
import { PluginCatalogClient } from '@services/plugin-catalog/PluginCatalogClient';
import type { PluginCatalogSources } from '@services/plugin-catalog/PluginCatalogSources';
import { MiniAppStore } from '@application/mini-app/MiniAppStore';
import { MiniAppCatalogService } from '../MiniAppCatalogService';

function createStore(): MiniAppStore {
  const domains: KvDomainDescriptor[] = [
    { name: 'mini_apps', summary: 'apps', driver: new MemoryKvDriver({ id: 'mini-apps' }), visibility: 'opaque', writableBy: 'host', physicalPrefix: 'apps.' },
    { name: 'mini_app_data', summary: 'data', driver: new MemoryKvDriver({ id: 'mini-app-data' }), visibility: 'opaque', writableBy: 'host', physicalPrefix: 'data.' },
  ];
  return new MiniAppStore(new KvService(new KvDomainRegistry(domains)));
}

describe('MiniAppCatalogService', () => {
  it('从共享 registry 发现、安装并更新小程序，且保留来源身份', async () => {
    const registryUrl = 'https://assets.example/registry.json';
    let version = '1.0.0';
    let html = '<!doctype html><link rel="stylesheet" href="styles/app.css"><h1>围棋学习</h1>';
    let css = 'body { color: black; }';
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === registryUrl) {
        return new Response(JSON.stringify({
          schemaVersion: 1,
          name: 'weiqi-assets',
          description: 'assets',
          baseUrl: 'https://assets.example/',
          resources: [{
            id: 'go-learning',
            type: 'miniapp',
            name: '围棋理论学习',
            summary: '逐个知识点学习并练习',
            path: 'mini-apps/go-learning/miniapp.json',
            category: '围棋',
          }],
        }), { status: 200 });
      }
      if (url.endsWith('/miniapp.json')) {
        return new Response(JSON.stringify({
          id: 'go-learning',
          name: '围棋理论学习',
          description: '逐个知识点学习并练习',
          type: 'miniapp',
          version,
          entry: 'index.html',
          files: ['index.html', 'styles/app.css'],
        }), { status: 200 });
      }
      if (url.endsWith('/index.html')) return new Response(html, { status: 200 });
      if (url.endsWith('/styles/app.css')) return new Response(css, { status: 200 });
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;
    const client = new PluginCatalogClient({ fetchImpl });
    const sources = {
      list: async () => [{ url: registryUrl, official: true }],
    } as unknown as PluginCatalogSources;
    const store = createStore();
    const catalog = new MiniAppCatalogService(store, { client, sources });

    const first = await catalog.browse();
    // 列表浏览只请求 registry 和 manifest，不下载任何工程文件。
    expect(fetchImpl.mock.calls.map((call) => String(call[0])).some((url) => url.endsWith('/index.html'))).toBe(false);
    expect(first.failures).toEqual([]);
    expect(first.items).toHaveLength(1);
    expect(first.items[0]?.state).toBe('new');

    const beforeBundle = fetchImpl.mock.calls.length;
    const installed = await catalog.install(first.items[0]!);
    const bundleRequests = fetchImpl.mock.calls.slice(beforeBundle).filter(([input]) =>
      String(input).endsWith('/miniapp.json') || String(input).endsWith('/index.html') || String(input).endsWith('/styles/app.css'));
    expect(bundleRequests.every(([, init]) => init?.cache === 'no-store')).toBe(true);
    expect(fetchImpl.mock.calls.map((call) => String(call[0])).filter((url) => url.endsWith('/index.html'))).toHaveLength(1);
    expect(installed).toMatchObject({ ok: true, action: 'installed' });
    expect((await store.get('go-learning'))?.manifest.category).toBe('围棋');
    expect((await store.get('go-learning'))?.files['styles/app.css']).toContain('color: black');
    expect((await store.get('go-learning'))?.catalogRef).toEqual({
      registryUrl,
      resourceId: 'go-learning',
    });
    await store.setData('go-learning', 'learning-progress', { learned: ['气'], attempts: 3 });

    expect((await catalog.browse()).items[0]?.state).toBe('installed');
    version = '1.1.0';
    html = '<!doctype html><link rel="stylesheet" href="styles/app.css"><h1>围棋理论学习 · 更新</h1>';
    css = 'body { color: purple; }';
    const updated = await catalog.browse();
    expect(updated.items[0]?.state).toBe('update');
    expect((await catalog.install(updated.items[0]!)).action).toBe('updated');
    expect((await store.get('go-learning'))?.manifest.version).toBe('1.1.0');
    expect((await store.get('go-learning'))?.files['styles/app.css']).toContain('purple');
    expect(await store.getData('go-learning', 'learning-progress')).toEqual({
      learned: ['气'],
      attempts: 3,
    });
  });

  it('不覆盖同 ID 但来源不同的本地小程序', async () => {
    const registryUrl = 'https://assets.example/registry.json';
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === registryUrl) return new Response(JSON.stringify({
        schemaVersion: 1, name: 'assets', description: 'assets',
        baseUrl: 'https://assets.example/',
        resources: [{ id: 'go-learning', type: 'miniapp', name: '在线围棋学习', summary: 'online', path: 'mini-apps/go-learning/miniapp.json' }],
      }), { status: 200 });
      if (url.endsWith('/miniapp.json')) return new Response(JSON.stringify({
        id: 'go-learning', name: '在线围棋学习', description: 'online',
        type: 'miniapp', version: '1.0.0', entry: 'index.html',
      }), { status: 200 });
      if (url.endsWith('/index.html')) return new Response('<h1>online</h1>', { status: 200 });
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;
    const sources = { list: async () => [{ url: registryUrl, official: true }] } as unknown as PluginCatalogSources;
    const store = createStore();
    await store.save({
      id: 'go-learning', name: '本地围棋学习', description: 'local',
      version: '1.0.0', entry: 'index.html',
    }, '<h1>local</h1>');
    const catalog = new MiniAppCatalogService(store, {
      client: new PluginCatalogClient({ fetchImpl }),
      sources,
    });
    const result = await catalog.browse();
    expect(result.items[0]?.state).toBe('conflict');
    expect((await catalog.install(result.items[0]!)).ok).toBe(false);
    expect((await store.get('go-learning'))?.manifest.name).toBe('本地围棋学习');
  });
  it('下载到的 manifest 版本落后于目录版本时拒绝覆盖本地', async () => {
    const registryUrl = 'https://assets.example/registry.json';
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === registryUrl) return new Response(JSON.stringify({
        schemaVersion: 1, name: 'assets', description: 'assets',
        baseUrl: 'https://assets.example/',
        resources: [{ id: 'go-learning', type: 'miniapp', name: '围棋学习', summary: '更新', path: 'mini-apps/go-learning/miniapp.json' }],
      }), { status: 200 });
      if (url.endsWith('/miniapp.json')) return new Response(JSON.stringify({
        id: 'go-learning', name: '围棋学习', description: '旧缓存',
        type: 'miniapp', version: init?.cache === 'no-store' ? '1.0.5' : '1.0.6',
        entry: 'index.html',
      }), { status: 200 });
      if (url.endsWith('/index.html')) return new Response('<h1>stale</h1>', { status: 200 });
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;
    const store = createStore();
    await store.save({
      id: 'go-learning', name: '围棋学习', description: '本地版本',
      version: '1.0.4', entry: 'index.html',
    }, '<h1>local</h1>', { registryUrl, resourceId: 'go-learning' });
    const catalog = new MiniAppCatalogService(store, {
      client: new PluginCatalogClient({ fetchImpl }),
      sources: { list: async () => [{ url: registryUrl, official: true }] } as unknown as PluginCatalogSources,
    });
    const item = (await catalog.browse()).items[0]!;
    expect(item.state).toBe('update');
    await expect(catalog.install(item)).rejects.toThrow('目录 1.0.6，下载 1.0.5');
    expect((await store.get('go-learning'))?.manifest.version).toBe('1.0.4');
    expect((await store.get('go-learning'))?.html).toBe('<h1>local</h1>');
  });

});
