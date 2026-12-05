import { describe, expect, it } from 'vitest';
import { PromptManager } from '../PromptManager';

describe('PromptManager', () => {
  it('注册、读取、更新、删除，并保持版本', async () => {
    const manager = new PromptManager();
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

  it('初始化只加载宿主提供的当前提示词，不恢复任何历史数据', async () => {
    const manager = new PromptManager();
    await manager.register({ id: 'stale.prompt', name: '旧记录', content: '旧内容', source: '旧宿主' });
    await manager.initialize([{ id: 'chat.base', name: '基础对话', content: '当前版本', source: '宿主内置', version: 1, updatedAt: 0, module: 'chat', level: 'core' }]);
    expect(manager.list().map((entry) => entry.id)).toEqual(['chat.base']);
    expect(manager.get('chat.base')).toBe('当前版本');
    expect(() => manager.get('stale.prompt')).toThrow('未注册');
  });

  it('拒绝重复注册和读取不存在的 ID', async () => {
    const manager = new PromptManager();
    await manager.initialize();
    await manager.register({ id: 'x', name: 'X', content: 'body', source: 'test' });
    await expect(manager.register({ id: 'x', name: 'X2', content: 'body', source: 'test' })).rejects.toThrow('已存在');
    expect(() => manager.get('missing')).toThrow('未注册');
  });

  it('按调用顺序应用覆盖，最后一个插件生效且未知 ID 不会新增', async () => {
    const manager = new PromptManager();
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
