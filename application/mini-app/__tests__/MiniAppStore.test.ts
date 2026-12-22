import { describe, expect, it, vi } from 'vitest';
import { KvService } from '../../skill/kv/KvService';
import { KvDomainRegistry } from '../../skill/kv/KvDomains';
import { MemoryKvDriver } from '../../skill/kv/KvDrivers';
import type { KvDomainDescriptor } from '../../skill/kv/KvTypes';
import { MiniAppStore } from '../MiniAppStore';
import { MiniAppHostBridge } from '../MiniAppHostBridge';
import type { IModelGateway, ModelRequest } from '../../model/IModelGateway';
import type { KvKit } from '../../skill/kv/KvKit';

function createStore(): { store: MiniAppStore; kv: KvService } {
  const domains: KvDomainDescriptor[] = [
    {
      name: 'mini_apps',
      summary: 'apps',
      driver: new MemoryKvDriver({ id: 'apps' }),
      visibility: 'opaque',
      writableBy: 'host',
      physicalPrefix: 'apps.',
    },
    {
      name: 'mini_app_data',
      summary: 'app data',
      driver: new MemoryKvDriver({ id: 'app-data' }),
      visibility: 'opaque',
      writableBy: 'host',
      physicalPrefix: 'data.',
    },
  ];
  const kv = new KvService(new KvDomainRegistry(domains));
  return { store: new MiniAppStore(kv), kv };
}

function createKit(kv: KvService): KvKit {
  return { service: kv, primitives: [], systemSuffix: '', outputService: { setProgressListener: vi.fn(), subscribeProgress: vi.fn(() => () => {}) }, outputWorkflowOperators: [] } as unknown as KvKit;
}

const manifest = {
  id: 'go-qa',
  name: '围棋知识问答',
  description: '沉浸式围棋问答',
  version: '1.0.0',
  entry: 'index.html',
} as const;

describe('MiniAppStore', () => {
  it('保存、读取、列举和删除小程序工件', async () => {
    const { store } = createStore();
    const saved = await store.save(manifest, '<!doctype html><h1>围棋问答</h1>');
    expect(saved.manifest).toEqual(manifest);
    expect((await store.get('go-qa'))?.html).toContain('围棋问答');
    expect(await store.list()).toEqual([manifest]);
    await store.delete('go-qa');
    expect(await store.get('go-qa')).toBeNull();
  });



  it('按最近使用时间排序，并在内容更新时保留使用时间', async () => {
    const { store } = createStore();
    await store.save(manifest, '<p>QA</p>');
    await store.save({ ...manifest, id: 'go-study', name: '围棋学习' }, '<p>Study</p>');
    await store.save({ ...manifest, id: 'weather', name: '天气' }, '<p>Weather</p>');
    await store.markUsed('go-qa');
    await store.markUsed('weather');
    expect((await store.list()).map((item) => item.id)).toEqual(['weather', 'go-qa', 'go-study']);
    const lastUsedAt = (await store.get('weather'))?.lastUsedAt;
    await store.writeFile('weather', 'index.html', '<p>Weather updated</p>');
    expect((await store.get('weather'))?.lastUsedAt).toBe(lastUsedAt);
    expect((await store.list())[0]?.id).toBe('weather');
  });

  it('卸载不等待运行数据清理完成', async () => {
    const { store, kv } = createStore();
    await store.save(manifest, '<p>Go</p>');
    vi.spyOn(kv, 'listMeta').mockImplementation(
      () => new Promise(() => { /* 模拟 IndexedDB 运行数据清理迟迟未完成 */ }),
    );

    await expect(store.delete('go-qa')).resolves.toBeUndefined();
    expect(await store.get('go-qa')).toBeNull();
  });

  it('保存和增量维护多文件工程，并拒绝越界路径', async () => {
    const { store } = createStore();
    await store.save(manifest, '<!doctype html><link rel="stylesheet" href="styles/app.css"><script src="scripts/app.js"></script>');
    await store.writeFile('go-qa', 'styles/app.css', 'body { color: red; }');
    await store.writeFile('go-qa', 'scripts/app.js', 'document.body.dataset.ready = "1";');
    expect(await store.listFiles('go-qa')).toEqual(['index.html', 'scripts/app.js', 'styles/app.css']);
    expect(await store.readFile('go-qa', 'styles/app.css')).toContain('color: red');
    await store.save(manifest, '<!doctype html><h1>更新入口</h1>');
    expect(await store.readFile('go-qa', 'styles/app.css')).toContain('color: red');
    expect(await store.readFile('go-qa', 'index.html')).toContain('更新入口');
    await expect(store.writeFile('go-qa', '../outside.js', 'bad')).rejects.toThrow('相对路径');
    await store.deleteFile('go-qa', 'scripts/app.js');
    expect(await store.listFiles('go-qa')).toEqual(['index.html', 'styles/app.css']);
    await expect(store.deleteFile('go-qa', 'index.html')).rejects.toThrow('不能删除');
  });

  it('读取旧版 html 持久化记录时自动映射为 index.html', async () => {
    const { store, kv } = createStore();
    await kv.put('mini_apps', 'go-qa', {
      manifest,
      html: '<!doctype html><h1>旧版应用</h1>',
      createdAt: 1,
      updatedAt: 2,
    });
    const loaded = await store.get('go-qa');
    expect(loaded?.files).toEqual({ 'index.html': '<!doctype html><h1>旧版应用</h1>' });
    expect(loaded?.html).toContain('旧版应用');
  });

  it('读取时保留在线资源来源标识', async () => {
    const { store } = createStore();
    const catalogRef = {
      registryUrl: 'https://assets.example/registry.json',
      resourceId: 'go-learning',
    };
    await store.save(manifest, '<p>Go</p>', catalogRef);
    expect((await store.get('go-qa'))?.catalogRef).toEqual(catalogRef);
  });

  it('按小程序 id 隔离运行数据，删除小程序时一并清理', async () => {
    const { store } = createStore();
    await store.save(manifest, '<!doctype html><p>Go</p>');
    await store.save({ ...manifest, id: 'go-study', name: '围棋学习' }, '<p>Study</p>');
    await store.setData('go-qa', 'draft', { question: '什么是气？' });
    await store.setData('go-study', 'draft', { lesson: 1 });
    expect(await store.getData('go-qa', 'draft')).toEqual({ question: '什么是气？' });
    expect(await store.getData('go-study', 'draft')).toEqual({ lesson: 1 });
    await store.delete('go-qa');
    expect(await store.getData('go-study', 'draft')).toEqual({ lesson: 1 });
  });

  it('导出和恢复运行数据时严格隔离小程序，并替换目标数据', async () => {
    const { store } = createStore();
    await store.save(manifest, '<p>Go</p>');
    await store.save({ ...manifest, id: 'go-study', name: '围棋学习' }, '<p>Study</p>');
    await store.setData('go-qa', 'progress', { learned: [1, 2] });
    await store.setData('go-study', 'progress', { learned: [9] });
    const backup = await store.exportData('go-qa');
    expect(backup).toEqual([{ key: 'progress', value: { learned: [1, 2] } }]);
    await store.setData('go-qa', 'temporary', true);
    await store.restoreData('go-qa', backup);
    expect(await store.getData('go-qa', 'progress')).toEqual({ learned: [1, 2] });
    expect(await store.getData('go-qa', 'temporary')).toBeNull();
    expect(await store.getData('go-study', 'progress')).toEqual({ learned: [9] });
    await expect(store.restoreData('go-qa', [{ key: '../bad', value: 1 }])).rejects.toThrow('key 不合法');
  });

  it('拒绝不可序列化或超限的运行数据', async () => {
    const { store } = createStore();
    await store.save(manifest, '<p>Go</p>');
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    await expect(store.setData('go-qa', 'cyclic', cyclic)).rejects.toThrow('可 JSON 序列化');
    await expect(store.setData('go-qa', 'large', 'x'.repeat(100_001))).rejects.toThrow('不能超过');
  });

  it('小程序不存在时拒绝读写运行数据', async () => {
    const { store } = createStore();
    await expect(store.getData('go-qa', 'draft')).rejects.toThrow('小程序不存在');
    await expect(store.setData('go-qa', 'draft', 'x')).rejects.toThrow('小程序不存在');
  });

  it('小程序网络请求复用 web_fetch 代理并返回原始文本', async () => {
    const { store, kv } = createStore();
    await store.save(manifest, '<p>Go</p>');
    const fetchImpl = vi.fn(async () => new Response('v_s_sh600519="1~贵州茅台~sh600519~1500.00~2.00~0.13~100";', {
      status: 200,
      headers: { 'content-type': 'text/plain; charset=UTF-8' },
    }));
    const bridge = new MiniAppHostBridge(
      { isReady: () => false, execute: vi.fn() },
      createKit(kv),
      { proxyUrl: 'https://proxy.example', timeoutMs: 5000, fetchImpl },
    );
    const api = bridge.createApi('go-qa');
    const result = await api.fetch('https://qt.gtimg.cn/q=s_sh600519');
    expect(result.ok).toBe(true);
    expect(result.text).toContain('贵州茅台');
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://proxy.example/?url=' + encodeURIComponent('https://qt.gtimg.cn/q=s_sh600519'),
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('宿主 P2P API 只向已安装的小程序开放会话能力', async () => {
    const { store, kv } = createStore();
    await store.save(manifest, '<p>Go</p>');
    const p2p = {
      getRoomState: vi.fn(async () => ({ roomId: 'ROOM123', version: 0, data: null, deleted: false, updatedAt: null })),
      putRoomState: vi.fn(async () => ({ roomId: 'ROOM123', version: 1, data: { group: {} }, deleted: false, updatedAt: null })),
      deleteRoomState: vi.fn(async () => ({ roomId: 'ROOM123', version: 2, deleted: true as const })),
      create: vi.fn(async () => ({ sessionId: 's1', roomId: 'ROOM123', secret: 'secret-123' })),
      join: vi.fn(async () => ({ sessionId: 's2' })),
      sendMessage: vi.fn(async () => {}),
      sendFile: vi.fn(async () => 'transfer-1'),
      sendAudio: vi.fn(async () => 'voice-transfer-1'),
      pauseFile: vi.fn(async () => {}),
      resumeFile: vi.fn(async () => {}),
      cancelFile: vi.fn(async () => {}),
      download: vi.fn(async () => {}),
      openFile: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
      onEvent: vi.fn(() => () => {}),
    };
    const bridge = new MiniAppHostBridge(
      { isReady: () => false, execute: vi.fn() },
      createKit(kv),
      { proxyUrl: 'https://proxy.example', timeoutMs: 5000 },
    );
    const api = bridge.createApi('go-qa', undefined, undefined, undefined, undefined, p2p);
    expect(await api.p2p.create()).toEqual({ sessionId: 's1', roomId: 'ROOM123', secret: 'secret-123' });
    expect(await api.p2p.join('ROOM123', 'secret-123')).toEqual({ sessionId: 's2' });
    expect(await api.p2p.getRoomState('ROOM123')).toMatchObject({ version: 0, data: null });
    await api.p2p.putRoomState('ROOM123', 0, { group: {} });
    await api.p2p.deleteRoomState('ROOM123', 1);
    expect(p2p.getRoomState).toHaveBeenCalledWith('ROOM123');
    expect(p2p.putRoomState).toHaveBeenCalledWith('ROOM123', 0, { group: {} });
    expect(p2p.deleteRoomState).toHaveBeenCalledWith('ROOM123', 1);
    await api.p2p.sendMessage('s1', 'hello');
    await api.p2p.sendFile('s1', new Blob(['hello']), 'hello.txt');
    await api.p2p.sendAudio('s1', 'record-1');
    await api.p2p.download('file-1');
    await api.p2p.disconnect('s1');
    expect(p2p.sendMessage).toHaveBeenCalledWith('s1', 'hello');
    expect(p2p.sendFile).toHaveBeenCalledWith('s1', expect.any(Blob), 'hello.txt');
    expect(p2p.sendAudio).toHaveBeenCalledWith('s1', 'record-1');
    expect(p2p.download).toHaveBeenCalledWith('file-1');
    expect(p2p.disconnect).toHaveBeenCalledWith('s1');
    await store.delete('go-qa');
    await expect(api.p2p.create()).rejects.toThrow('小程序不存在');
  });

  it('宿主 LLM 桥复用 IModelGateway，且不把凭据暴露给调用方', async () => {
    const { store, kv } = createStore();
    await store.save(manifest, '<p>Go</p>');
    const execute = vi.fn(async (request: ModelRequest) => {
      expect(request.task).toBe('chat.reply');
      if (!request.tools?.length) {
        expect(request.options?.jsonMode).toBe(true);
        return { text: '{"answer":"气是棋子相邻的空交叉点"}', truncated: false };
      }
      expect(request.messages[0]?.role).toBe('system');
      expect(request.messages[0]?.content).toContain('嵌入式小程序的问答助手');
      request.onText?.('这不是 JSON');
      return { text: '这不是 JSON', truncated: false };
    });
    const gateway: IModelGateway = { isReady: () => true, execute };
    const bridge = new MiniAppHostBridge(gateway, createKit(kv), { proxyUrl: 'https://proxy.example', timeoutMs: 5000 });
    const api = bridge.createApi('go-qa');
    const events: unknown[] = [];
    const result = await api.llm.execute({
      prompt: '什么是气？',
      output: {
        format: 'json',
        schema: {
          type: 'object',
          required: ['answer'],
          properties: { answer: { type: 'string' } },
          additionalProperties: false,
        },
      },
    }, (event) => events.push(event));
    expect(result.data).toEqual({ answer: '气是棋子相邻的空交叉点' });
    expect(events.some((event) => (event as { type?: string }).type === 'progress')).toBe(true);
    expect(events.some((event) => (event as { type?: string }).type === 'text')).toBe(true);
    await api.set('history', [{ role: 'user', content: '什么是气？' }]);
    expect(await api.get('history')).toEqual([{ role: 'user', content: '什么是气？' }]);
    expect(execute).toHaveBeenCalledTimes(2);
  });
  it('宿主音频接口按小程序安装状态进行隔离调用', async () => {
    const { store, kv } = createStore();
    await store.save(manifest, '<p>Go</p>');
    const audio = {
      record: {
        start: vi.fn(async () => ({ startedAt: 1 })),
        stop: vi.fn(async () => ({ id: 'r1', name: 'test', mimeType: 'audio/webm', size: 12, durationMs: 1000, createdAt: 1 })),
        cancel: vi.fn(async () => {}),
      },
      list: vi.fn(async () => []),
      delete: vi.fn(async () => {}),
      rename: vi.fn(async (_id: string, name: string) => ({ id: 'r1', name, mimeType: 'audio/webm', size: 12, durationMs: 1000, createdAt: 1 })),
      download: vi.fn(async () => {}),
      play: vi.fn(async () => {}),
      pause: vi.fn(async () => {}),
      resume: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
    };
    const bridge = new MiniAppHostBridge(
      { isReady: () => false, execute: vi.fn() },
      createKit(kv),
      { proxyUrl: 'https://proxy.example', timeoutMs: 5000 },
    );
    const api = bridge.createApi('go-qa', undefined, undefined, undefined, audio);
    expect(await api.audio.record.start()).toEqual({ startedAt: 1 });
    await api.audio.record.stop();
    expect(await api.audio.list()).toEqual([]);
    await api.audio.play('r1');
    await api.audio.rename('r1', '会议记录');
    expect(audio.rename).toHaveBeenCalledWith('r1', '会议记录');
    await api.audio.download('r1');
    expect(audio.download).toHaveBeenCalledWith('r1');
    expect(audio.record.start).toHaveBeenCalledOnce();
    expect(audio.record.stop).toHaveBeenCalledOnce();
    expect(audio.play).toHaveBeenCalledWith('r1');

    await store.delete('go-qa');
    await expect(api.audio.list()).rejects.toThrow('小程序不存在');
  });

});
