import { describe, expect, it } from 'vitest';
import { PromptManager, type PromptEntry } from '@application/prompt/PromptManager';
import { PromptAssetSyncService } from '../PromptAssetSyncService';
import type { PluginCatalogClient } from '@services/plugin-catalog/PluginCatalogClient';
import type { PluginCatalogSources } from '@services/plugin-catalog/PluginCatalogSources';

async function createManager(): Promise<PromptManager> {
  const manager = new PromptManager();
  const entry: PromptEntry = {
    id: 'miniapp.dev.system',
    name: '小程序开发提示词',
    content: 'host default',
    source: 'host',
    version: 1,
    updatedAt: 0,
    module: 'mini-app',
    level: 'help',
    loadPolicy: 'on_demand',
  };
  await manager.initialize([entry]);
  return manager;
}

describe('PromptAssetSyncService', () => {
  it('只覆盖宿主已登记的 Prompt ID', async () => {
    const manager = await createManager();
    const client = {
      fetchRegistry: async () => ({
        resources: [{ resource: { id: 'prompt.core', type: 'prompt' }, manifestUrl: 'https://assets.example/prompts/core/prompt.json', baseUrl: 'https://assets.example/' }],
      }),
      fetchPromptBundle: async () => ({
        id: 'prompt.core',
        name: '核心提示词',
        version: 1,
        prompts: [{ id: 'miniapp.dev.system', name: '小程序开发提示词', content: '来自 weiqi-assets 的提示词' }],
      }),
    } as unknown as PluginCatalogClient;
    const sources = {
      list: async () => [{ url: 'https://assets.example/registry.json', official: true }],
    } as unknown as PluginCatalogSources;
    const result = await new PromptAssetSyncService(client, sources).sync(manager);
    expect(result).toEqual({ applied: 1, errors: [] });
    expect(manager.get('miniapp.dev.system')).toBe('来自 weiqi-assets 的提示词');
  });

  it('拒绝包含宿主未知 Prompt ID 的资源包', async () => {
    const manager = await createManager();
    const client = {
      fetchRegistry: async () => ({
        resources: [{ resource: { id: 'prompt.core', type: 'prompt' }, manifestUrl: 'https://assets.example/prompts/core/prompt.json', baseUrl: 'https://assets.example/' }],
      }),
      fetchPromptBundle: async () => ({
        id: 'prompt.core',
        name: '核心提示词',
        version: 1,
        prompts: [{ id: 'unknown.prompt', name: '未知提示词', content: 'not allowed' }],
      }),
    } as unknown as PluginCatalogClient;
    const sources = {
      list: async () => [{ url: 'https://assets.example/registry.json', official: true }],
    } as unknown as PluginCatalogSources;
    const result = await new PromptAssetSyncService(client, sources).sync(manager);
    expect(result.applied).toBe(0);
    expect(result.errors[0]).toContain('unknown.prompt');
    expect(manager.get('miniapp.dev.system')).toBe('host default');
  });
});
