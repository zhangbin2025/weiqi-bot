import { describe, expect, it, vi } from 'vitest';
import type { IModelGateway } from '../../model/IModelGateway';
import type { ToolKit } from '../ToolLoop';
import { buildRemoteToolKit } from '../ChatToolKitBuilder';

const localResourceKit: ToolKit = {
  tools: [{
    name: 'local_plugin_list',
    description: 'List local custom plugins',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  }],
  executors: {
    local_plugin_list: async () => ({
      observation: '{"plugins":[]}', ok: true, detail: 'List local plugins', preparatory: true,
    }),
  },
  systemPrompt: async () => '本地自建资源只读说明',
};

function deps(extra: Partial<Parameters<typeof buildRemoteToolKit>[0]> = {}) {
  return {
    gateway: {} as IModelGateway,
    webTools: { proxyUrl: 'https://proxy.example', timeoutMs: 1000 },
    getPreviousSkillIds: () => [],
    setPreviousSkillIds: vi.fn(),
    localResourceToolKit: localResourceKit,
    ...extra,
  };
}

describe('buildRemoteToolKit local resource bridge', () => {
  it('keeps local read tools available when no remote MCP provider is configured', async () => {
    const kit = await buildRemoteToolKit(deps(), [], false);

    expect(kit.tools.map((tool) => tool.name)).toContain('local_plugin_list');
    expect(kit.executors['local_plugin_list']).toBe(localResourceKit.executors['local_plugin_list']);
    await expect(kit.systemPrompt?.()).resolves.toContain('本地自建资源只读说明');
  });

  it('combines local read tools with remote MCP tools', async () => {
    const remoteKit: ToolKit = {
      tools: [{
        name: 'remote_publish',
        description: 'Remote action',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
      }],
      executors: { remote_publish: async () => ({ observation: 'ok', ok: true, detail: 'remote' }) },
      systemPrompt: async () => '远程 MCP 说明',
    };
    const kit = await buildRemoteToolKit(deps({ remoteToolKitProvider: async () => remoteKit }), [], false);

    expect(kit.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['local_plugin_list', 'remote_publish']));
    const prompt = await kit.systemPrompt?.();
    expect(prompt).toContain('本地自建资源只读说明');
    expect(prompt).toContain('远程 MCP 说明');
  });

  it('does not expose developer write tools to the remote role', async () => {
    const developerOnlyKit: ToolKit = {
      tools: ['plugin_write', 'skill_write', 'miniapp_write_file', 'miniapp_delete'].map((name) => ({
        name, description: name, parameters: { type: 'object', properties: {} },
      })),
      executors: {},
    };
    const kit = await buildRemoteToolKit(deps({ pluginToolKit: developerOnlyKit }), [], false);
    const names = kit.tools.map((tool) => tool.name);

    expect(names).not.toEqual(expect.arrayContaining([
      'plugin_write', 'skill_write', 'miniapp_write_file', 'miniapp_delete',
    ]));
    expect(names).toContain('local_plugin_list');
  });

  it('retains local read tools when remote MCP discovery fails', async () => {
    const kit = await buildRemoteToolKit(deps({
      remoteToolKitProvider: async () => { throw new Error('MCP offline'); },
    }), [], false);

    expect(kit.tools.map((tool) => tool.name)).toContain('local_plugin_list');
    await expect(kit.systemPrompt?.()).resolves.toContain('MCP offline');
  });
});
