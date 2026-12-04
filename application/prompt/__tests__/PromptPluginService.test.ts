import { describe, expect, it, vi } from 'vitest';
import type { IPluginRuntime, PluginArtifact } from '../../../domain/plugin/types';
import { PromptManager, type PromptEntry, type PromptStore } from '../PromptManager';
import { applyEnabledPromptPlugins } from '../PromptPluginService';

class MemoryStore implements PromptStore {
  private entries = new Map<string, PromptEntry>();
  async list() { return [...this.entries.values()]; }
  async put(entry: PromptEntry) { this.entries.set(entry.id, { ...entry }); }
  async remove(id: string) { this.entries.delete(id); }
}

function artifact(id: string, updatedAt: number, enabled = true): PluginArtifact {
  return {
    id, name: id, pointId: 'prompt', version: 1, enabled, origin: 'manual', intent: '',
    code: id, spec: { pointId: 'prompt', version: 1, entry: 'apply', hostApi: [], limits: {
      timeoutMs: 1000, memoryBytes: 1024, maxStackBytes: 1024, maxCodeBytes: 1024,
      maxOutputBytes: 1024, maxLogs: 1,
    } }, createdAt: updatedAt, updatedAt, history: [],
  };
}

describe('applyEnabledPromptPlugins', () => {
  it('按更新时间执行，后一个插件覆盖前一个，停用插件不执行', async () => {
    const manager = new PromptManager(new MemoryStore());
    await manager.initialize([{ id: 'chat.base', name: '基础', content: '内置', source: '宿主内置', version: 1, updatedAt: 0 }]);
    const plugins = [artifact('later', 20), artifact('disabled', 30, false), artifact('earlier', 10)];
    const runtime = {
      run: vi.fn(async (code: string) => ({
        ok: true as const,
        output: { 'chat.base': code },
        logs: [], elapsedMs: 1,
      })),
      dispose: async () => {},
    } as unknown as IPluginRuntime;
    const result = await applyEnabledPromptPlugins(manager, { list: async () => plugins }, runtime);
    expect(result).toEqual({ applied: 2, errors: [] });
    expect(runtime.run).toHaveBeenCalledTimes(2);
    expect(manager.get('chat.base')).toBe('later');
    expect(manager.getEntry('chat.base')?.source).toContain('later');
  });

  it('忽略未知 ID 和格式错误的输出', async () => {
    const manager = new PromptManager(new MemoryStore());
    await manager.initialize([{ id: 'chat.base', name: '基础', content: '内置', source: '宿主内置', version: 1, updatedAt: 0 }]);
    const runtime = {
      run: vi.fn(async () => ({ ok: true as const, output: { 'unknown.id': '内容' }, logs: [], elapsedMs: 1 })),
      dispose: async () => {},
    } as unknown as IPluginRuntime;
    const result = await applyEnabledPromptPlugins(manager, { list: async () => [artifact('unknown', 1)] }, runtime);
    expect(result.errors).toHaveLength(1);
    expect(manager.get('chat.base')).toBe('内置');
  });
});
