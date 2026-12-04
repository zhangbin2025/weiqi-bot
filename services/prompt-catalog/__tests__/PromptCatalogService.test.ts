import { describe, expect, it, vi } from 'vitest';
import { PromptManager, type PromptEntry, type PromptStore } from '../../../application/prompt/PromptManager';
import { PromptCatalogService } from '../PromptCatalogService';

class MemoryStore implements PromptStore {
  private entries = new Map<string, PromptEntry>();
  async list() { return [...this.entries.values()]; }
  async put(entry: PromptEntry) { this.entries.set(entry.id, { ...entry }); }
  async remove(id: string) { this.entries.delete(id); }
}

describe('PromptCatalogService', () => {
  it('从提示词插件注册、更新并删除已撤下的 Prompt ID', async () => {
    const manager = new PromptManager(new MemoryStore());
    await manager.initialize();
    let resources = [{ id: 'prompt.test', type: 'prompt', name: '测试提示词插件', summary: '测试', path: 'prompts/test/prompt.json' }];
    let manifest = {
      id: 'prompt.test', name: '测试提示词插件', type: 'prompt', version: 1,
      prompts: [
        { id: 'test.one', name: '第一条', content: 'v1' },
        { id: 'test.two', name: '第二条', content: 'will be removed' },
      ],
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/registry.json')) {
        return new Response(JSON.stringify({
          baseUrl: 'https://assets.example/',
          resources,
        }), { status: 200 });
      }
      return new Response(JSON.stringify(manifest), { status: 200 });
    });
    const service = new PromptCatalogService(manager, fetchMock as typeof fetch);

    const first = await service.sync(true);
    expect(first).toEqual({ updated: 2, errors: [] });
    expect(manager.get('test.one')).toBe('v1');
    expect(manager.get('test.two')).toBe('will be removed');

    manifest = { ...manifest, version: 2, prompts: [{ id: 'test.one', name: '第一条新版', content: 'v2' }] };
    const second = await service.sync(true);
    expect(second).toEqual({ updated: 2, errors: [] });
    expect(manager.get('test.one')).toBe('v2');
    expect(manager.getEntry('test.one')?.name).toBe('第一条新版');
    expect(manager.getEntry('test.one')?.source).toBe('prompt.test@2');
    expect(manager.getEntry('test.two')).toBeUndefined();

    resources = [];
    const third = await service.sync(true);
    expect(third).toEqual({ updated: 1, errors: [] });
    expect(manager.getEntry('test.one')).toBeUndefined();
  });

  it('插件清单存在错误时不应用部分更新', async () => {
    const manager = new PromptManager(new MemoryStore());
    await manager.initialize();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/registry.json')) {
        return new Response(JSON.stringify({
          baseUrl: 'https://assets.example/',
          resources: [{ id: 'prompt.bad', type: 'prompt', name: '错误插件', summary: '测试', path: 'prompts/bad/prompt.json' }],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        id: 'prompt.bad', name: '错误插件', type: 'prompt', version: 1,
        prompts: [
          { id: 'valid.first', name: '有效项', content: 'must not be applied' },
          { id: 'INVALID ID', name: '无效项', content: 'bad' },
        ],
      }), { status: 200 });
    });
    const result = await new PromptCatalogService(manager, fetchMock as typeof fetch).sync(true);
    expect(result.updated).toBe(0);
    expect(result.errors).toHaveLength(1);
    expect(manager.list()).toHaveLength(0);
  });

});
