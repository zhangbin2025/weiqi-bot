import { describe, expect, it, vi } from 'vitest';
import { PluginCatalogClient } from '../PluginCatalogClient';
import type { ParsedRegistryResource } from '../PluginCatalogClient';

function miniAppItem(): ParsedRegistryResource {
  return {
    resource: { id: 'go-learning', type: 'miniapp' },
    manifestUrl: 'https://assets.example/mini-apps/go-learning/miniapp.json',
    baseUrl: 'https://assets.example/',
  };
}

describe('PluginCatalogClient mini app resources', () => {
  it('读取 V1 manifest 和单文件入口', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/miniapp.json')) {
        return new Response(JSON.stringify({
          id: 'go-learning',
          name: '围棋学习',
          description: '逐个知识点学习',
          type: 'miniapp',
          version: '1.0.0',
          entry: 'index.html',
        }), { status: 200 });
      }
      if (url.endsWith('/index.html')) return new Response('<!doctype html><h1>围棋学习</h1>', { status: 200 });
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;
    const bundle = await new PluginCatalogClient({ fetchImpl }).fetchMiniAppBundle(miniAppItem());
    expect(bundle.manifest).toMatchObject({ id: 'go-learning', entry: 'index.html' });
    expect(bundle.html).toContain('围棋学习');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('按 manifest.files 下载同源多文件工程', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/miniapp.json')) return new Response(JSON.stringify({
        id: 'go-learning', name: '围棋学习', description: '逐个知识点学习',
        type: 'miniapp', version: '1.0.0', entry: 'index.html',
        files: ['index.html', 'styles/app.css', 'scripts/app.js'],
      }), { status: 200 });
      if (url.endsWith('/index.html')) return new Response('<link rel="stylesheet" href="styles/app.css"><script src="scripts/app.js"></script>', { status: 200 });
      if (url.endsWith('/styles/app.css')) return new Response('body { color: red; }', { status: 200 });
      if (url.endsWith('/scripts/app.js')) return new Response('console.log("ok")', { status: 200 });
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;
    const bundle = await new PluginCatalogClient({ fetchImpl }).fetchMiniAppBundle(miniAppItem());
    expect(Object.keys(bundle.files).sort()).toEqual(['index.html', 'scripts/app.js', 'styles/app.css']);
    expect(bundle.files['styles/app.css']).toContain('color: red');
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('在下载入口前拒绝多文件或路径型入口', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      id: 'go-learning',
      name: '围棋学习',
      description: '逐个知识点学习',
      type: 'miniapp',
      version: '1.0.0',
      entry: '../other.html',
    }), { status: 200 })) as unknown as typeof fetch;
    await expect(new PluginCatalogClient({ fetchImpl }).fetchMiniAppBundle(miniAppItem()))
      .rejects.toThrow('入口必须是 index.html');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
