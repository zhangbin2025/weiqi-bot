import { describe, expect, it } from 'vitest';
import { promptBehavior } from './PromptBehavior';
import { getActivePromptManager, setActivePromptManager } from '../../prompt/PromptManager';

describe('promptBehavior', () => {
  it('接受 Prompt ID 到非空提示词正文的映射', () => {
    expect(promptBehavior.validateOutput({ 'chat.conversation.system': '自定义内容' }, {})).toEqual({
      entryFound: true, outputIsArray: false, missingFields: [],
    });
  });

  it('拒绝空映射、数组和无效条目', () => {
    expect(promptBehavior.validateOutput({}, {}).entryFound).toBe(false);
    expect(promptBehavior.validateOutput([], {}).entryFound).toBe(false);
    expect(promptBehavior.validateOutput({ 'bad id': '正文' }, {}).entryFound).toBe(false);
    expect(promptBehavior.validateOutput({ 'valid.id': '  ' }, {}).entryFound).toBe(false);
    expect(promptBehavior.validateOutput({ 'not.registered': '正文' }, {}).entryFound).toBe(false);
    expect(promptBehavior.validateOutput({ 'plugin.prompt.behavior': 'not-json' }, {}).entryFound).toBe(false);
  });

  it('没有活动 PromptManager 时仍可读取宿主内置提示词', () => {
    const active = getActivePromptManager();
    setActivePromptManager(undefined);
    try {
      expect(promptBehavior.label).toBe('提示词插件');
      expect(promptBehavior.contractLines).toContain('function apply(input)');
      expect(promptBehavior.contractLines).toContain('tool.web_fetch');
    } finally {
      setActivePromptManager(active);
    }
  });

  it('模型可见的插件说明从 PromptManager 按 ID 读取', () => {
    expect(promptBehavior.label).toBe('提示词插件');
    expect(promptBehavior.contractLines).toContain('function apply(input)');
    expect(promptBehavior.contractLines).toContain('tool.web_fetch');
    expect(promptBehavior.pointIdDescription).toContain('稳定工具接口 ID');
    expect(promptBehavior.contractHint({ entryFound: false, outputIsArray: false, missingFields: ['invalid-object'] }))
      .toContain('稳定提示词接口 ID');
    expect(promptBehavior.contractHint({ entryFound: false, outputIsArray: false, missingFields: ['unknown-id:missing.id'] }))
      .toContain('missing.id');
    expect(promptBehavior.formatResult([{ 'tool.web_fetch': {} }])).toContain('tool.web_fetch');
    expect(promptBehavior.formatResult([])).toContain('未返回');
    expect(promptBehavior.trialScopeLabel()).toBe('空输入');
  });

  it('将插件行为文案集中在一个稳定 Prompt ID 中', () => {
    const entries = getActivePromptManager()?.list() ?? [];
    const ids = entries.filter((entry) => entry.id.startsWith('plugin.prompt.')).map((entry) => entry.id);
    expect(ids).toEqual(['plugin.prompt.behavior']);
  });

  it('使用 apply 入口并以空对象作为试算输入', () => {
    expect(promptBehavior.buildTrialCases({})).toEqual({
      ok: true,
      cases: [{ input: {}, label: '提示词覆盖映射' }],
      usedCustomInput: false,
    });
  });
});
