import { describe, expect, it } from 'vitest';
import { buildChatHelpToolKit } from '../ChatHelpToolKitBuilder';

describe('buildChatHelpToolKit module registration', () => {
  const moduleTool = { name: 'task_read', description: '读取自定义资源', parameters: { type: 'object' } };
  const baseKit = {
    tools: [],
    executors: { task_read: async () => ({ observation: 'ok', ok: true, detail: '读取完成' }) },
    helpModules: {
      task: { content: '任务模块帮助内容', tools: [moduleTool] },
      web: { content: '网页模块帮助内容', tools: [
        { name: 'web_fetch', description: '读取网页', parameters: { type: 'object' } },
        { name: 'web_cache_read', description: '读取网页缓存', parameters: { type: 'object' } },
      ] },
    },
  };

  const build = (restoredToolModules: string[] = []) => buildChatHelpToolKit({
    baseKit: {
      ...baseKit,
      executors: {
        ...baseKit.executors,
        web_fetch: async () => ({ observation: 'web', ok: true, detail: 'web' }),
        web_cache_read: async () => ({ observation: 'cache', ok: true, detail: 'cache' }),
        web_read_pdf: async () => ({ observation: 'pdf', ok: true, detail: 'pdf' }),
        web_read_image: async () => ({ observation: 'image', ok: true, detail: 'image' }),
      },
    },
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
    const kit = build(['task']);
    expect(kit.tools.map((tool) => tool.name)).toContain('task_read');
    expect(kit.tools.map((tool) => tool.name)).toContain('help');
    const systemPrompt = typeof kit.systemPrompt === 'function' ? await kit.systemPrompt() : kit.systemPrompt ?? '';
    expect(systemPrompt).toContain('基础系统提示词');
    expect(systemPrompt).toContain('任务模块帮助内容');
  });

  it('网页模块统一开放网页正文、PDF 和图片读取工具，不再注册 files 模块', async () => {
    const kit = build();
    const help = kit.executors.help!;
    const web = await help('{"module":"web"}');
    expect(web.activateTools?.map((tool) => tool.name)).toEqual(['web_fetch', 'web_cache_read', 'web_read_pdf', 'web_read_image']);
    const files = await help('{"module":"files"}');
    expect(files.ok).toBe(false);
  });

  it('忽略当前注册表中不存在的模块 ID', () => {
    const kit = build(['missing']);
    expect(kit.tools.map((tool) => tool.name)).toEqual(['help']);
  });
});
