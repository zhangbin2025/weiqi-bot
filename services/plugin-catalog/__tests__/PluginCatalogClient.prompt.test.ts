import { describe, expect, it, vi } from 'vitest';
import { PluginCatalogClient } from '../PluginCatalogClient';
import type { ParsedRegistryResource } from '../PluginCatalogClient';

function promptItem(): ParsedRegistryResource {
  return {
    resource: { id: 'prompt.core', type: 'prompt' },
    manifestUrl: 'https://assets.example/prompts/core/prompt.json',
    baseUrl: 'https://assets.example/',
  };
}

describe('PluginCatalogClient prompt resources', () => {
  it('读取并校验纯 JSON 提示词包', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      id: 'prompt.core',
      name: '核心提示词',
      type: 'prompt',
      version: 1,
      prompts: [{ id: 'miniapp.dev.system', name: '小程序开发', content: '只调用 miniapp_save' }],
    }), { status: 200 })) as unknown as typeof fetch;
    const bundle = await new PluginCatalogClient({ fetchImpl }).fetchPromptBundle(promptItem());
    expect(bundle).toMatchObject({
      id: 'prompt.core',
      version: 1,
      prompts: [{ id: 'miniapp.dev.system', content: '只调用 miniapp_save' }],
    });
  });

  it('拒绝重复 Prompt ID', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      id: 'prompt.core',
      name: '核心提示词',
      type: 'prompt',
      version: 1,
      prompts: [
        { id: 'same.prompt', name: 'A', content: 'A' },
        { id: 'same.prompt', name: 'B', content: 'B' },
      ],
    }), { status: 200 })) as unknown as typeof fetch;
    await expect(new PluginCatalogClient({ fetchImpl }).fetchPromptBundle(promptItem()))
      .rejects.toThrow('Prompt ID 重复');
  });
});
