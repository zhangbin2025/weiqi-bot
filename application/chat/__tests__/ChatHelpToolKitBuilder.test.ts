import { describe, expect, it } from 'vitest';
import { buildChatHelpToolKit } from '../ChatHelpToolKitBuilder';

describe('buildChatHelpToolKit', () => {
  it('GitHub 插件启用后直接开放工具，help 只返回说明', async () => {
    const githubTool = { name: 'github_get', description: '读取文件', parameters: { type: 'object' } };
    const githubKit = {
      tools: [githubTool],
      executors: { github_get: async () => ({ observation: 'file', ok: true, detail: '读取完成' }) },
    };
    const kit = buildChatHelpToolKit({
      baseKit: { tools: [], executors: {} },
      taskPlans: { tools: [], executors: {} },
      taskResources: { tools: [], executors: {} },
      sessionMemoryTools: undefined,
      githubKit,
    });

    expect(kit.tools.map((tool) => tool.name)).toContain('github_get');
    expect(kit.tools.map((tool) => tool.name)).toContain('help');
    const helpResult = await kit.executors.help('{"module":"github"}');
    expect(helpResult.ok).toBe(true);
    expect(helpResult.observation).toContain('github_get');
    expect(helpResult.activateTools).toBeUndefined();
  });
});
