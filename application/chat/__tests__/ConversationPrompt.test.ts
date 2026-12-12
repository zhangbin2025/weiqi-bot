import { describe, it, expect } from 'vitest';
import {
  buildConversationMessages, isContextOverflowError,
  CONTEXT_CAPACITY_NOTICE, CONVERSATION_SYSTEM_PROMPT, CONTEXT_LIMITS, ensureTaskPlanSystemPrompt,
} from '../ConversationPrompt';

describe('buildConversationMessages — 完整历史，不压缩不裁剪', () => {

  it('自定义 system 只补入简短模块入口，不注入任务详细规则', () => {
    const system = ensureTaskPlanSystemPrompt('插件自定义规则。');
    expect(system).toContain('插件自定义规则。');
    expect(system).toContain('help(module=\"task\")');
    expect(system).toContain('help(module=\"memory\")');
    expect(system).not.toContain('task_plan_save');
    expect(system).not.toContain('task_resource_read');
  });
  it('全局提示词只保留简短意图原则和模块帮助入口', () => {
    expect(CONVERSATION_SYSTEM_PROMPT).toContain('help(module)');
    expect(CONVERSATION_SYSTEM_PROMPT).toContain('不因请求复杂、多步骤或耗时而自行创建任务');
    expect(CONVERSATION_SYSTEM_PROMPT).not.toContain('task_plan_save');
    expect(CONVERSATION_SYSTEM_PROMPT).not.toContain('task_resource_read');
  });

  it('system 在最前，完整历史按原顺序跟随', () => {
    const history = [
      { role: 'user' as const, content: '第一句' },
      { role: 'assistant' as const, content: '第一答' },
      { role: 'user' as const, content: '追问' },
    ];
    const messages = buildConversationMessages(history);
    expect(messages[0]).toEqual({ role: 'system', content: CONVERSATION_SYSTEM_PROMPT });
    expect(messages.slice(1).map((m) => m.content)).toEqual(['第一句', '第一答', '追问']);
  });

  it('只有用户主动引用的旁路展示块才进入后续上下文', () => {
    const messages = buildConversationMessages([
      { role: 'assistant', content: '热搜已展示', displayMarkdown: '百度热搜：A、B', contextLinked: false },
      { role: 'assistant', content: '财经新闻已展示', displayMarkdown: '同花顺新闻：C、D', contextLinked: true },
    ]);
    expect(messages[1]!.content).toBe('热搜已展示');
    expect(messages[2]!.content).toContain('[用户引用的旁路输出]');
    expect(messages[2]!.content).toContain('同花顺新闻：C、D');
    expect(messages[2]!.content).not.toContain('百度热搜');
  });

  it('超过旧消息窗口仍完整保留，不静默丢弃', () => {
    const history = Array.from({ length: 30 }, (_, i) => ({
      role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `msg-${i}`,
    }));
    const messages = buildConversationMessages(history);
    expect(messages).toHaveLength(history.length + 1);
    expect(messages[1]!.content).toBe('msg-0');
    expect(messages[messages.length - 1]!.content).toBe('msg-29');
  });

  it('端点报告上下文溢出时识别并提示新建会话', () => {
    expect(isContextOverflowError(new Error('maximum context length exceeded'))).toBe(true);
    expect(isContextOverflowError(new Error('network timeout'))).toBe(false);
    expect(CONTEXT_CAPACITY_NOTICE).toContain('新建会话');
    expect(CONTEXT_LIMITS.maxCharsPerMessage).toBeGreaterThan(0);
  });
});
