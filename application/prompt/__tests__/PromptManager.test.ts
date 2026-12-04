import { describe, expect, it } from 'vitest';
import { PromptManager, type PromptEntry, type PromptStore } from '../PromptManager';

class MemoryPromptStore implements PromptStore {
  entries = new Map<string, PromptEntry>();
  async list() { return [...this.entries.values()]; }
  async put(entry: PromptEntry) { this.entries.set(entry.id, { ...entry }); }
  async remove(id: string) { this.entries.delete(id); }
}

describe('PromptManager', () => {
  it('注册、读取、更新、删除，并保持版本', async () => {
    const store = new MemoryPromptStore();
    const manager = new PromptManager(store);
    await manager.initialize();
    const created = await manager.register({ id: 'chat.base', name: '基础对话', content: 'v1', source: 'builtin' });
    expect(manager.get('chat.base')).toBe('v1');
    const updated = await manager.update('chat.base', 'v2', '用户插件：测试');
    expect(updated.version).toBe(created.version + 1);
    expect(manager.getEntry('chat.base')?.source).toBe('用户插件：测试');
    expect(manager.list()).toHaveLength(1);
    await manager.register({ id: 'test.template', name: '模板', content: 'hello {{name}} / {{unbound}}', source: 'test' });
    expect(manager.render('test.template', { name: '围棋' })).toBe('hello 围棋 / {{unbound}}');
    await manager.remove('chat.base');
    expect(manager.list()).toHaveLength(1);
    await manager.remove('test.template');
    expect(manager.list()).toHaveLength(0);
  });

  it('未传宿主默认清单时从持久化存储恢复已注册提示词', async () => {
    const store = new MemoryPromptStore();
    const first = new PromptManager(store);
    await first.initialize();
    await first.register({ id: 'persisted.prompt', name: '持久化', content: '保存的内容', source: 'test' });
    const second = new PromptManager(store);
    await second.initialize();
    expect(second.get('persisted.prompt')).toBe('保存的内容');
  });

  it('拒绝重复注册和读取不存在的 ID', async () => {
    const manager = new PromptManager(new MemoryPromptStore());
    await manager.initialize();
    await manager.register({ id: 'x', name: 'X', content: 'body', source: 'test' });
    await expect(manager.register({ id: 'x', name: 'X2', content: 'body', source: 'test' })).rejects.toThrow('已存在');
    expect(() => manager.get('missing')).toThrow('未注册');
  });

  it('加载宿主内置清单时保留其他注册项并清理旧 assets 内置插件记录', async () => {
    const store = new MemoryPromptStore();
    await store.put({ id: 'extra.prompt', name: '额外提示词', content: '自定义注册项', source: 'custom', version: 1, updatedAt: 1 });
    await store.put({ id: 'legacy.prompt', name: '旧内置插件项', content: '旧内容', source: 'prompt.core@1', version: 1, updatedAt: 1 });
    const manager = new PromptManager(store);
    await manager.initialize([{ id: 'chat.base', name: '基础对话', content: '宿主版本', source: '宿主内置', version: 1, updatedAt: 0 }]);
    expect(manager.get('extra.prompt')).toBe('自定义注册项');
    expect(manager.getEntry('legacy.prompt')).toBeUndefined();
    expect(manager.get('chat.base')).toBe('宿主版本');
  });

  it('按调用顺序应用覆盖，最后一个插件生效且未知 ID 不会新增', async () => {
    const store = new MemoryPromptStore();
    const manager = new PromptManager(store);
    const defaults = [{ id: 'chat.base', name: '基础对话', content: '内置', source: 'builtin', version: 1, updatedAt: 0 }];
    await manager.initialize(defaults);
    expect(await manager.applyOverrides({ 'chat.base': '插件 A', 'unknown.id': '忽略' }, '插件 A')).toBe(1);
    expect(await manager.applyOverrides({ 'chat.base': '插件 B' }, '插件 B')).toBe(1);
    expect(manager.get('chat.base')).toBe('插件 B');
    expect(manager.getEntry('chat.base')?.source).toBe('插件 B');
    expect(manager.getEntry('unknown.id')).toBeUndefined();
    await manager.initialize(defaults);
    expect(manager.get('chat.base')).toBe('内置');
    expect(manager.getEntry('chat.base')?.source).toBe('builtin');
  });

});
