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

  it('模块用途简介从统一提示词模块读取并展示给模型', () => {
    const kit = createHelpToolKit({ output: { content: '文件输出规则' }, web: { content: '网页媒体读取规则' } });
    const moduleDescription = kit.tools[0].parameters as { properties: { module: { description: string } } };
    expect(moduleDescription.properties.module.description).toContain('output：生成 HTML、Markdown、JSON、CSV 等文件');
    expect(moduleDescription.properties.module.description).toContain('web：搜索和读取公开网页正文、PDF 与图片，获取资料并核对网页信息。');
    expect(moduleDescription.properties.module.description).not.toContain('files：');
  });

  it('未登记能力简介的模块不允许静默使用代码兜底文案', () => {
    expect(() => createHelpToolKit({ custom: { content: '自定义模块说明' } })).toThrow('未注册的 Prompt ID：module.help.description.custom');
  });

  it('未知模块通过集中提示词模板反馈可用模块', async () => {
    const kit = createHelpToolKit({ task: { content: '任务规则' }, memory: { content: '记忆规则' } });
    const result = await kit.executors.help('{"module":"unknown"}');
    expect(result.ok).toBe(false);
    expect(result.observation).toContain('task、memory');
  });
});
