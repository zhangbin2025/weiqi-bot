import { describe, expect, it } from 'vitest';
import { KvService } from '../../skill/kv/KvService';
import { KvDomainRegistry } from '../../skill/kv/KvDomains';
import { MemoryKvDriver } from '../../skill/kv/KvDrivers';
import type { KvDomainDescriptor } from '../../skill/kv/KvTypes';
import { MiniAppStore } from '../MiniAppStore';
import { createMiniAppDevToolKit } from '../MiniAppDevTools';
import { getPromptText } from '../../prompt/PromptManager';

function createStore(): MiniAppStore {
  const domains: KvDomainDescriptor[] = [
    {
      name: 'mini_apps', summary: 'apps', driver: new MemoryKvDriver(),
      visibility: 'opaque', writableBy: 'host', physicalPrefix: 'apps.',
    },
    {
      name: 'mini_app_data', summary: 'data', driver: new MemoryKvDriver(),
      visibility: 'opaque', writableBy: 'host', physicalPrefix: 'data.',
    },
  ];
  return new MiniAppStore(new KvService(new KvDomainRegistry(domains)));
}

describe('Mini App developer tools', () => {
  it('LLM 可以通过工具创建、列举和删除小程序', async () => {
    const store = createStore();
    const kit = createMiniAppDevToolKit(store);
    const miniAppHelp = kit.helpModules?.['mini-app'];
    expect(miniAppHelp).toBeDefined();
    expect(kit.tools).toHaveLength(0);
    const entryPrompt = getPromptText('miniapp.dev.entry');
    expect(entryPrompt).toContain('help(module="mini-app")');
    expect(entryPrompt).not.toContain('help(module="plugin")');
    expect(entryPrompt).not.toContain('help(module="skill")');
    const developerPrompt = typeof miniAppHelp?.content === 'function'
      ? await miniAppHelp.content()
      : miniAppHelp?.content ?? '';
    expect(miniAppHelp?.tools.map((tool) => tool.name)).toContain('miniapp_save');
    expect(miniAppHelp?.tools.map((tool) => tool.name)).toContain('miniapp_write_file');
    expect(miniAppHelp?.tools.map((tool) => tool.name)).toContain('miniapp_help');
    expect(miniAppHelp?.tools.map((tool) => tool.name)).toContain('miniapp_debug_run');
    expect(miniAppHelp?.tools.map((tool) => tool.name)).toContain('miniapp_debug_read');
    expect(miniAppHelp?.tools.map((tool) => tool.name)).not.toContain('skill_write');
    expect(miniAppHelp?.tools.map((tool) => tool.name)).not.toContain('plugin_write');
    expect(developerPrompt).toContain('不是交付下载的普通网页');
    expect(developerPrompt).toContain('miniapp_help(topic)');
    expect(developerPrompt).toContain('window.miniapp.llm.execute');
    expect(developerPrompt).toContain('禁止旧版 chat/chat()');
    expect(developerPrompt).toContain('不会自动继承小程序上一次调用的对话历史');
    expect(developerPrompt).toContain('miniapp_debug_run(id)');
    expect(developerPrompt).not.toContain('window.miniapp.llm.chat');
    expect(developerPrompt).not.toContain('320px');

    const llmHelp = await kit.executors['miniapp_help']!(JSON.stringify({ topic: 'llm' }));
    expect(llmHelp.ok).toBe(true);
    expect(llmHelp.observation).toContain('window.miniapp.llm.execute');
    expect(llmHelp.observation).toContain('result.data');
    expect(llmHelp.observation).toContain("{format:'json',schema?}");
    expect(llmHelp.observation).toContain("不要传 {format:'text'}");
    expect(llmHelp.observation).toContain('不会自动携带此前调用的对话历史');
    const uiHelp = await kit.executors['miniapp_help']!(JSON.stringify({ topic: 'ui' }));
    expect(uiHelp.observation).toContain('320px');
    expect(uiHelp.observation).toContain('mobile-first');
    const audioHelp = await kit.executors['miniapp_help']!(JSON.stringify({ topic: 'audio' }));
    expect(audioHelp.ok).toBe(true);
    expect(audioHelp.observation).toContain('window.miniapp.audio.record.start()');
    expect(audioHelp.observation).toContain('window.miniapp.audio.list()');
    expect(audioHelp.observation).toContain('p2p.sendAudio(sessionId, recordId)');
    expect(audioHelp.observation).toContain('宿主播放器');
    expect(audioHelp.observation).toContain('iframe sandbox');
    const p2pHelp = await kit.executors['miniapp_help']!(JSON.stringify({ topic: 'p2p' }));
    expect(p2pHelp.ok).toBe(true);
    expect(p2pHelp.observation).toContain('window.miniapp.p2p.create(roomId)');
    expect(p2pHelp.observation).toContain('sendFile(sessionId, file, name)');
    expect(p2pHelp.observation).toContain('sendAudio(sessionId, recordId)');
    expect(p2pHelp.observation).toContain('100 MB');
    expect(p2pHelp.observation).toContain('双方都可以主动发送消息和文件');
    expect(p2pHelp.observation).toContain('getRoomState(roomId)');
    expect(p2pHelp.observation).toContain('putRoomState(roomId, expectedVersion, data)');
    expect(p2pHelp.observation).toContain('deleteRoomState(roomId, expectedVersion)');
    expect(p2pHelp.observation).toContain('并发修改会报版本冲突');
    const saveTool = miniAppHelp?.tools.find((tool) => tool.name === 'miniapp_save');
    const manifestSchema = (saveTool?.parameters as { properties?: { manifest?: { properties?: Record<string, unknown> } } })
      .properties?.manifest?.properties;
    expect(manifestSchema).toHaveProperty('category');
    const manifest = {
      id: 'go-qa', name: '围棋知识问答', description: '沉浸式问答', category: '围棋',
      version: '1.0.0', entry: 'index.html',
    };
    const saved = await kit.executors['miniapp_save']!(JSON.stringify({
      manifest, html: '<!doctype html><h1>围棋问答</h1>',
    }));
    expect(saved.ok).toBe(true);
    expect((await store.get('go-qa'))?.manifest.name).toBe('围棋知识问答');
    expect((await store.get('go-qa'))?.manifest.category).toBe('围棋');

    const written = await kit.executors['miniapp_write_file']!(JSON.stringify({
      id: 'go-qa', path: 'scripts/app.js', content: 'console.log("ready")',
    }));
    expect(written.ok).toBe(true);
    const files = await kit.executors['miniapp_list_files']!(JSON.stringify({ id: 'go-qa' }));
    expect(files.observation).toContain('scripts/app.js');
    const read = await kit.executors['miniapp_read_file']!(JSON.stringify({
      id: 'go-qa', path: 'scripts/app.js',
    }));
    expect(read.observation).toContain('console.log("ready")');

    const debugRun = await kit.executors['miniapp_debug_run']!(JSON.stringify({ id: 'go-qa' }));
    expect(debugRun.ok).toBe(true);
    expect(debugRun.observation).toContain('/mini-app/index.html?id=debug-');
    const debugId = debugRun.observation.match(/调试会话 ID：([a-z0-9-]+)/)?.[1];
    expect(debugId).toBeTruthy();
    expect((await store.get(debugId!))?.manifest.name).toContain('（调试）');
    expect((await store.list()).map((app) => app.id)).not.toContain(debugId);
    expect(await store.getData(debugId!, '__debug_session')).toBeNull();
    await store.setData(debugId!, 'isolated', true);
    expect(await store.getData('go-qa', 'isolated')).toBeNull();
    await store.appendDebugDiagnostics(debugId!, {
      timestamp: Date.now(), level: 'error', source: 'runtime',
      event: 'window.error', message: 'ReferenceError: missingValue is not defined',
    });
    const debugRead = await kit.executors['miniapp_debug_read']!(JSON.stringify({ id: debugId }));
    expect(debugRead.ok).toBe(true);
    expect(debugRead.observation).toContain('ReferenceError: missingValue');
    expect(debugRead.observation).toContain('错误：1');

    const listed = await kit.executors['miniapp_list']!('{}');
    expect(listed.ok).toBe(true);
    expect(listed.observation).toContain('go-qa');

    const deleted = await kit.executors['miniapp_delete']!(JSON.stringify({ id: 'go-qa' }));
    expect(deleted.ok).toBe(true);
    expect(await store.get('go-qa')).toBeNull();
  });
});
