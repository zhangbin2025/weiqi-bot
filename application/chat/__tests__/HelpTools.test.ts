import { describe, expect, it } from 'vitest';
import { createHelpToolKit } from '../HelpTools';

describe('统一 help 工具', () => {
  it('返回模块帮助并在后续请求开放该模块工具', async () => {
    const taskTool = { name: 'task_plan_save', description: 'save', parameters: { type: 'object' } };
    const kit = createHelpToolKit({ task: { content: '任务规则正文', tools: [taskTool] } });
    const result = await kit.executors.help('{"module":"task"}');
    expect(result.ok).toBe(true);
    expect(result.observation).toContain('任务规则正文');
    expect(result.activateTools).toEqual([taskTool]);
    expect(result.preparatory).toBe(true);
  });

  it('未知模块通过集中提示词模板反馈可用模块', async () => {
    const kit = createHelpToolKit({ task: { content: '任务规则' }, memory: { content: '记忆规则' } });
    const result = await kit.executors.help('{"module":"unknown"}');
    expect(result.ok).toBe(false);
    expect(result.observation).toContain('task、memory');
  });
});
