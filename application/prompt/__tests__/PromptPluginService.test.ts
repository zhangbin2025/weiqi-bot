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


describe('工具提示词包插件契约', () => {
  const bundle = (description: string) => ({
    contractVersion: 1 as const,
    model: { description: `${description} / model`, parameters: {
      url: '模型 URL', headers: '模型请求头', storeOnly: '模型仅缓存',
    } },
    workflow: { description: `${description} / workflow`, parameters: {
      url: '工作流 URL', headers: '工作流请求头', storeOnly: '工作流仅缓存',
    } },
  });

  it('完整实现工具接口后整体覆盖模型与工作流提示词包', async () => {
    const manager = new PromptManager(new MemoryStore());
    const original = bundle('内置');
    await manager.initialize([{
      id: 'tool.web_fetch', name: 'web_fetch', content: JSON.stringify(original),
      source: '宿主内置', version: 1, updatedAt: 0,
    }]);
    const runtime = {
      run: vi.fn(async () => ({
        ok: true as const, output: { 'tool.web_fetch': bundle('插件') }, logs: [], elapsedMs: 1,
      })),
      dispose: async () => {},
    } as unknown as IPluginRuntime;
    const result = await applyEnabledPromptPlugins(manager, { list: async () => [artifact('tool-plugin', 1)] }, runtime);
    expect(result).toEqual({ applied: 1, errors: [] });
    const active = JSON.parse(manager.get('tool.web_fetch'));
    expect(active.model.description).toBe('插件 / model');
    expect(active.workflow.description).toBe('插件 / workflow');
    expect(active.model.parameters.storeOnly).toBe('模型仅缓存');
    expect(active.workflow.parameters.storeOnly).toBe('工作流仅缓存');
  });

  it('工具包缺少工作流或参数时整个插件输出不生效', async () => {
    const manager = new PromptManager(new MemoryStore());
    const original = bundle('内置');
    await manager.initialize([{
      id: 'tool.web_fetch', name: 'web_fetch', content: JSON.stringify(original),
      source: '宿主内置', version: 1, updatedAt: 0,
    }]);
    const partial = bundle('不完整');
    delete (partial.workflow.parameters as Record<string, string>).headers;
    const runtime = {
      run: vi.fn(async () => ({
        ok: true as const,
        output: { 'tool.web_fetch': partial, 'chat.base': '另一项' },
        logs: [], elapsedMs: 1,
      })),
      dispose: async () => {},
    } as unknown as IPluginRuntime;
    const result = await applyEnabledPromptPlugins(manager, { list: async () => [artifact('partial-plugin', 1)] }, runtime);
    expect(result.applied).toBe(0);
    expect(result.errors[0]).toContain('workflow.parameters.headers');
    expect(JSON.parse(manager.get('tool.web_fetch')).model.description).toBe('内置 / model');
  });
});
