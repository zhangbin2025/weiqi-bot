import { describe, it, expect } from 'vitest';
import {
  buildConversationMessages, isContextOverflowError,
  CONTEXT_CAPACITY_NOTICE, CONVERSATION_SYSTEM_PROMPT, CONTEXT_LIMITS, ensureTaskPlanSystemPrompt,
} from '../ConversationPrompt';

describe('buildConversationMessages — 完整历史，不压缩不裁剪', () => {

  it('动态插件 system 已包含任务规则时，仍补齐用户控制的记忆规则', () => {
    const system = ensureTaskPlanSystemPrompt('同一时刻最多只有一个任务处于 running。插件自定义规则。');
    expect(system).toContain('同一时刻最多只有一个任务处于 running');
    expect(system).toContain('记忆由用户完全控制');
    expect(ensureTaskPlanSystemPrompt(system)).toBe(system);
  });
  it('任务模式决策规则集中在唯一主提示词，执行提示词不重复决策', () => {
    expect(CONVERSATION_SYSTEM_PROMPT).toContain('任务模式由用户决定');
    expect(CONVERSATION_SYSTEM_PROMPT).toContain('默认使用 Direct ToolLoop');
    expect(CONVERSATION_SYSTEM_PROMPT).toContain('不要因为任务复杂、多步骤、耗时或工具调用较多而自行创建或升级任务');
    expect(CONVERSATION_SYSTEM_PROMPT).toContain('只有用户明确要求创建/切换任务时，才调用 task_plan_save');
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
