import { describe, expect, it } from 'vitest';
import { buildChatHelpToolKit } from '../ChatHelpToolKitBuilder';

describe('buildChatHelpToolKit session memory restore', () => {
  const moduleTool = { name: 'custom_read', description: '读取自定义资源', parameters: { type: 'object' } };
  const baseKit = {
    tools: [],
    executors: { custom_read: async () => ({ observation: 'ok', ok: true, detail: '读取完成' }) },
    helpModules: { custom: { content: '自定义模块帮助内容', tools: [moduleTool] } },
  };

  const build = (restoredToolModules: string[] = []) => buildChatHelpToolKit({
    baseKit,
    taskPlans: { tools: [], executors: {} },
    taskResources: { tools: [], executors: {} },
    sessionMemoryTools: undefined,
    githubKit: undefined,
    restoredToolModules,
    baseSystemPrompt: '基础系统提示词',
  });

  it('空记忆时只开放 help，不提前暴露模块工具', () => {
    const kit = build();
    expect(kit.tools.map((tool) => tool.name)).toEqual(['help']);
  });

  it('只恢复当前会话绑定的模块工具和对应帮助内容', async () => {
    const kit = build(['custom']);
    expect(kit.tools.map((tool) => tool.name)).toContain('custom_read');
    expect(kit.tools.map((tool) => tool.name)).toContain('help');
    const systemPrompt = typeof kit.systemPrompt === 'function' ? await kit.systemPrompt() : kit.systemPrompt ?? '';
    expect(systemPrompt).toContain('基础系统提示词');
    expect(systemPrompt).toContain('自定义模块帮助内容');
  });

  it('忽略当前注册表中不存在的模块 ID', () => {
    const kit = build(['missing']);
    expect(kit.tools.map((tool) => tool.name)).toEqual(['help']);
  });
});
