import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import bootstrap from '../bootstrap-prompts.json';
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
    const updated = await manager.update('chat.base', 'v2', 'prompt-plugin.core');
    expect(updated.version).toBe(created.version + 1);
    expect(manager.getEntry('chat.base')?.source).toBe('prompt-plugin.core');
    expect(manager.list()).toHaveLength(1);
    await manager.register({ id: 'test.template', name: '模板', content: 'hello {{name}} / {{unbound}}', source: 'test' });
    expect(manager.render('test.template', { name: '围棋' })).toBe('hello 围棋 / {{unbound}}');
    await manager.remove('chat.base');
    expect(manager.list()).toHaveLength(1);
    await manager.remove('test.template');
    expect(manager.list()).toHaveLength(0);
  });

  it('拒绝重复注册和读取不存在的 ID', async () => {
    const manager = new PromptManager(new MemoryPromptStore());
    await manager.initialize();
    await manager.register({ id: 'x', name: 'X', content: 'body', source: 'test' });
    await expect(manager.register({ id: 'x', name: 'X2', content: 'body', source: 'test' })).rejects.toThrow('已存在');
    expect(() => manager.get('missing')).toThrow('未注册');
  });

  it('启动用提示词快照与 weiqi-assets 发布源保持一致', () => {
    const published = JSON.parse(readFileSync(resolve(process.cwd(), '../weiqi-assets/prompts/core/prompt.json'), 'utf8'));
    expect(bootstrap).toEqual(published);
  });

});
