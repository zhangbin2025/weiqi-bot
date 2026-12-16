/**
 * ChatUseCase × 标准 tool-calling 智能体接线回归
 * 锁住：chat 角色装配 webTools 后走 WebToolLoop；纯闲聊不挂「访问过程」块；
 * 真正访问了网页才亮过程块，且标题与插件调试块区分。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChatUseCase } from '../ChatUseCase';
import { WEB_FETCH_TOOL_NAME } from '../WebFetchTool';
import type { ToolKit } from '../ToolLoop';
import type { IModelGateway } from '../../model/IModelGateway';
import type { IMessageRenderer } from '../../assistant/IMessageRenderer';
import type { ChatHistoryManager } from '../../assistant/ChatHistoryManager';
import type { TaskPlan } from '../TaskPlan';
import type { ChatRoleId } from '../ChatRole';

function renderer() {
  return {
    renderMessage: vi.fn().mockResolvedValue(undefined),
    clearMessages: vi.fn(), showTyping: vi.fn(), hideTyping: vi.fn(),
    showCountdownJump: vi.fn(),
    renderPluginTrace: vi.fn().mockResolvedValue(undefined),
    beginStreamingMessage: vi.fn().mockReturnValue(true),
    appendStreamingMessage: vi.fn(),
    resetStreamingMessage: vi.fn(),
    finishStreamingMessage: vi.fn().mockResolvedValue(undefined),
    beginPluginTrace: vi.fn().mockReturnValue(true),
    appendPluginTraceStep: vi.fn(),
    finishPluginTrace: vi.fn(),
  } as unknown as IMessageRenderer & {
    beginPluginTrace: ReturnType<typeof vi.fn>;
    appendPluginTraceStep: ReturnType<typeof vi.fn>;
    renderPluginTrace: ReturnType<typeof vi.fn>;
  };
}

function history(initialPlan: TaskPlan | null = null) {
  const store: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  let taskPlan = initialPlan;
  const manager = {
    getMessages: vi.fn(() => store),
    addMessage: vi.fn(async (m: { role: 'user' | 'assistant'; content: string }) => {
      const saved = { ...m, timestamp: 1 };
      store.push(saved);
      return saved;
    }),
    setCurrentSessionTitle: vi.fn().mockResolvedValue(undefined),
    getCurrentSession: vi.fn(() => ({ sessionId: 'session-1', messages: store })),
    getCurrentTaskPlan: vi.fn(async (sessionId?: string) => taskPlan && taskPlan.sessionId === sessionId ? taskPlan : null),
    replacePlan: (plan: TaskPlan) => { taskPlan = plan; },
    setCurrentTaskPlanStatus: vi.fn(async (status: TaskPlan['status']) => {
      if (taskPlan) taskPlan = { ...taskPlan, status };
      return taskPlan;
    }),
    saveTaskPlan: vi.fn(async (draft: { title: string; objective: string; analysis?: string; steps: TaskPlan['steps']; verification?: string[] }, sessionId?: string) => {
      taskPlan = {
        id: `task-saved-${(taskPlan?.version ?? 0) + 1}`, ...(sessionId ? { sessionId } : {}), version: 1,
        title: draft.title, objective: draft.objective, analysis: draft.analysis ?? '',
        steps: draft.steps.map((step) => ({ ...step, status: 'pending' as const })),
        verification: draft.verification ?? [], status: 'running', createdAt: 1, updatedAt: 2,
      };
      return taskPlan;
    }),
    getCurrentTaskExecutionTrace: vi.fn(async () => []),
    getSessionTaskPlans: vi.fn(async (sessionId: string) => taskPlan?.sessionId === sessionId ? [taskPlan] : []),
    getSessionTaskIds: vi.fn(async (sessionId: string) => taskPlan?.sessionId === sessionId ? [taskPlan.id] : []),
    getTaskResource: vi.fn(async (taskId: string) => taskPlan?.id === taskId
      ? { taskPlan, taskExecutionTrace: [], messages: [] } : null),
    appendTaskExecutionEvent: vi.fn(async () => undefined),
  };
  return { manager: manager as unknown as ChatHistoryManager, getTaskPlan: () => taskPlan };
}

const webTools = {
  proxyUrl: 'https://api.weiqi.lol', timeoutMs: 60_000,
  fetchImpl: vi.fn(async () => ({
    ok: true, status: 200, statusText: 'OK',
    headers: new Headers({ 'content-type': 'text/html' }),
    text: async () => '<html>柯洁</html>',
  })) as unknown as typeof fetch,
};

function gateway(steps: Array<{ text: string; toolCalls?: Array<{ id: string; name: string; arguments: string }> }>) {
  let i = 0;
  return {
    isReady: () => true,
    execute: vi.fn(async () => steps[Math.min(i++, steps.length - 1)]!),
  } as unknown as IModelGateway;
}

function make(gw: IModelGateway, r: ReturnType<typeof renderer>, h = history(), role: ChatRoleId = 'chat') {
  return new ChatUseCase(gw, h.manager, r, undefined, () => role, webTools);
}

const memoryKit: ToolKit = {
  tools: [{ name: 'memory_read', description: '按用户指令读取记忆', parameters: { type: 'object' } }],
  executors: { memory_read: async () => ({ observation: '记忆内容', ok: true, detail: '读取记忆' }) },
};

describe('ChatUseCase: chat 角色的网络智能体接线', () => {

  it('普通对话不挂载记忆工具，避免额外工具定义 token', async () => {
    const r = renderer();
    const gw = gateway([{ text: '你好' }]);
    const h = history();
    const uc = new ChatUseCase(
      gw, h.manager, r, undefined, () => 'chat', webTools,
      undefined, undefined, undefined, undefined, undefined, memoryKit,
    );
    await uc.send('你好');
    const request = (gw.execute as ReturnType<typeof vi.fn>).mock.calls[0]![0] as {
      tools: Array<{ name: string }>;
    };
    const names = request.tools.map((tool) => tool.name);
    expect(names).toContain('help');
    expect(names).not.toContain('memory_read');
    expect(names).not.toContain('task_plan_save');
    expect(names).not.toContain('task_plan_step_update');
    expect(names).not.toContain('web_read_pdf');
    expect(names).not.toContain('web_read_image');
  });

  it('查看 files 帮助后才开放 PDF 和图片工具', async () => {
    const r = renderer();
    const gw = gateway([
      { text: '', toolCalls: [{ id: 'help-files', name: 'help', arguments: '{"module":"files"}' }] },
      { text: '媒体工具已准备好。' },
    ]);
    const h = history();
    const uc = new ChatUseCase(gw, h.manager, r, undefined, () => 'chat', webTools);
    await uc.send('我需要读取 PDF 和图片');
    const requests = (gw.execute as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0] as {
      tools: Array<{ name: string }>;
    });
    expect(requests[0]!.tools.map((tool) => tool.name)).not.toContain('web_read_pdf');
    expect(requests[0]!.tools.map((tool) => tool.name)).not.toContain('web_read_image');
    expect(requests[1]!.tools.map((tool) => tool.name)).toContain('web_read_pdf');
    expect(requests[1]!.tools.map((tool) => tool.name)).toContain('web_read_image');
  });

  it('用户明确要求加载记忆时才挂载记忆工具', async () => {
    const r = renderer();
    const gw = gateway([
      { text: '', toolCalls: [{ id: 'help-memory', name: 'help', arguments: '{"module":"memory"}' }] },
      { text: '', toolCalls: [{ id: 'read-memory', name: 'memory_read', arguments: '{}' }] },
      { text: '我已读取指定记忆。' },
    ]);
    const h = history();
    const uc = new ChatUseCase(
      gw, h.manager, r, undefined, () => 'chat', webTools,
      undefined, undefined, undefined, undefined, undefined, memoryKit,
    );
    await uc.send('加载 weiqi-bot 的记忆');
    const requests = (gw.execute as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0] as {
      tools: Array<{ name: string }>;
    });
    expect(requests[0]!.tools.map((tool) => tool.name)).toContain('help');
    expect(requests[0]!.tools.map((tool) => tool.name)).not.toContain('memory_read');
    expect(requests[1]!.tools.map((tool) => tool.name)).toContain('memory_read');
  });

  beforeEach(() => {
    // webTools.fetchImpl 是模块级共享 spy，用例间必须清空调用记录
    webTools.fetchImpl.mockClear();
  });
  it('模型文本通过流式回调逐段显示，结束后定稿同一消息块', async () => {
    const r = renderer();
    const gw = {
      isReady: () => true,
      execute: vi.fn(async (req: { onText?: (delta: string) => void }) => {
        req.onText?.('第一部分');
        req.onText?.('第二部分');
        return { text: '第一部分第二部分', truncated: false };
      }),
    } as unknown as IModelGateway;
    await make(gw, r).send('生成语文试题');
    expect(r.beginStreamingMessage).toHaveBeenCalledTimes(1);
    expect(r.appendStreamingMessage.mock.calls).toEqual([['第一部分'], ['第二部分']]);
    expect(r.finishStreamingMessage).toHaveBeenCalledWith(
      '第一部分第二部分', undefined, undefined, undefined, [],
      1, expect.stringMatching(/^msg:/),
    );
    expect(r.renderMessage.mock.calls.some((call) => call[1] === false)).toBe(false);
  });

  it('纯闲聊（无 tool_calls）→ 不挂任何「访问过程」块', async () => {
    const r = renderer();
    await make(gateway([{ text: '你好呀' }]), r).send('你好');
    expect(r.beginPluginTrace).not.toHaveBeenCalled();
    expect(r.renderPluginTrace).not.toHaveBeenCalled();
    expect(r.appendPluginTraceStep).not.toHaveBeenCalled();
  });

  it('模型调 web_fetch → 亮过程块，标题是「访问过程」且步骤带 URL', async () => {
    const r = renderer();
    const gw = gateway([
      { text: '', toolCalls: [{ id: 'c1', name: WEB_FETCH_TOOL_NAME, arguments: '{"url":"https://example.com/"}' }] },
      { text: '网页讲的是柯洁。来源：https://example.com/' },
    ]);
    await make(gw, r).send('归纳这个网页 https://example.com/');
    expect(r.beginPluginTrace.mock.calls[0]?.[0]).toContain('访问过程');
    expect(r.beginPluginTrace.mock.calls[0]?.[1]).toEqual(expect.any(Function));
    expect(r.appendPluginTraceStep).toHaveBeenCalled();
    const appended = r.appendPluginTraceStep.mock.calls.flatMap((c) => c[0] as Array<{ source: string; detail: string }>);
    expect(appended.some((s) => s.source === 'web' && s.detail.includes('https://example.com/'))).toBe(true);
    expect(r.finishPluginTrace).toHaveBeenCalled();
  });

  it('dev 角色挂插件工具集，即使装配了 webTools 也不碰网络工具', async () => {
    const r = renderer();
    const kit: ToolKit = {
      tools: [{ name: 'plugin_list', description: '列出插件', parameters: { type: 'object' } }],
      executors: { plugin_list: async () => ({ observation: '无插件', ok: true, detail: '列出插件' }) },
      systemPrompt: () => Promise.resolve('你是插件开发智能体'),
    };
    const gw = gateway([{ text: '已就绪' }]);
    // 2026-11-24：plugin / skill-dev 合并为 dev；传旧 id 会回落 chat 并挂 web 工具
    const uc = new ChatUseCase(gw, history().manager, r, kit, () => 'dev', webTools);
    await uc.send('写个规则');
    expect(webTools.fetchImpl).not.toHaveBeenCalled();
    const req = (gw.execute as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    // 2026-11-24 角色合并：dev = chat 超集 ∪ 插件集，web 工具仍会挂在 tools 里，
    // 但本轮模型没调用它们（fetchImpl 零调用），且 system 用插件集的动态清单。
    // 旧断言 toEqual(['plugin_list']) 是「plugin 角色独占工具集」时期的口径。
    const names: string[] = req.tools.map((t: { name: string }) => t.name);
    expect(names).not.toContain('plugin_list');
    expect(names.filter((n) => n.startsWith('plugin_'))).toEqual([]);
    expect(names).toContain('help');
    expect(names).not.toContain('task_plan_save');
    expect(names).not.toContain('task_plan_step_update');
    expect(req.messages[0].content).not.toContain('你是插件开发智能体');
    expect(req.messages[0].content).not.toContain('同一时刻最多只有一个任务处于 running');
  });

  const pendingPlan: TaskPlan = {
    id: 'task-1', sessionId: 'session-1', version: 1, title: '修改项目', objective: '完成代码改造', analysis: '先检查再修改',
    steps: [{ id: 'inspect', description: '检查代码', status: 'pending' }],
    verification: ['运行单测'], status: 'running', createdAt: 1, updatedAt: 1,
  };

  it('跨消息继续当前会话绑定的任务时注入任务状态，不需要确认', async () => {
    const r = renderer();
    const h = history(pendingPlan);
    const gw = gateway([{ text: '从未完成步骤继续。' }]);
    await make(gw, r, h).send('继续检查');
    const request = (gw.execute as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { messages: Array<{ content: string }> };
    expect(request.messages[1]!.content).toContain('当前会话附加了以下任务档案');
    expect(request.messages[1]!.content).toContain('task-1');
    expect(request.messages[1]!.content).toContain('修改项目');
    expect(h.manager.setCurrentTaskPlanStatus).not.toHaveBeenCalled();
  });

  it('当前会话绑定的任务上下文不会阻止只读查询', async () => {
    const r = renderer();
    const h = history(pendingPlan);
    const gw = gateway([
      { text: '', toolCalls: [{ id: 'fetch', name: WEB_FETCH_TOOL_NAME, arguments: '{"url":"https://example.com/"}' }] },
      { text: '网页查询完成。' },
    ]);
    await make(gw, r, h).send('读取这个网页 https://example.com/');
    expect(webTools.fetchImpl).toHaveBeenCalledTimes(1);
    const request = (gw.execute as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { messages: Array<{ content: string }> };
    expect(request.messages.some((message) => message.content.includes('当前会话附加了以下任务档案'))).toBe(true);
    expect(h.getTaskPlan()?.id).toBe(pendingPlan.id);
    expect(h.manager.setCurrentTaskPlanStatus).not.toHaveBeenCalled();
  });

  it('当前会话保留任务绑定，用户升级独立请求后创建新任务并沿当前上下文继续', async () => {
    const r = renderer();
    r.beginPluginTrace.mockImplementation((...args: unknown[]) => {
      const onUpgrade = args[1] as (() => void) | undefined;
      onUpgrade?.();
      return true;
    });
    const h = history(pendingPlan);
    const gw = gateway([
      { text: '', toolCalls: [{ id: 'help-web', name: 'help', arguments: '{"module":"web"}' }] },
      { text: '', toolCalls: [{ id: 'fetch', name: WEB_FETCH_TOOL_NAME, arguments: '{"url":"https://example.com/"}' }] },
      { text: '', toolCalls: [{ id: 'help-task', name: 'help', arguments: '{"module":"task"}' }] },
      { text: '', toolCalls: [{ id: 'save-plan', name: 'task_plan_save', arguments: JSON.stringify({
        title: '查询网页标题', objective: '读取网页并提取标题', analysis: '网页读取已完成，接下来整理标题并核对结果。',
        steps: [{ description: '提取网页标题' }, { description: '核对标题并汇报' }], verification: ['标题来自目标网页'],
      }) }] },
      { text: '查询完成，已按任务计划继续。' },
    ]);
    await make(gw, r, h, 'dev').send('查询这个网页的标题');
    expect(h.manager.saveTaskPlan).toHaveBeenCalledOnce();
    expect(h.getTaskPlan()?.id).not.toBe(pendingPlan.id);
    expect(h.getTaskPlan()?.steps).toHaveLength(2);
    const requests = (gw.execute as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0] as {
      tools: Array<{ name: string }>;
      messages: Array<{ role: string; content: string }>;
    });
    expect(requests[0]!.messages.some((message) => message.content.includes('当前会话附加了以下任务档案'))).toBe(true);
    expect(requests[0]!.tools.map((tool) => (tool as { name: string }).name)).toEqual(['help']);
    expect(requests[1]!.tools.map((tool) => (tool as { name: string }).name)).toContain(WEB_FETCH_TOOL_NAME);
    expect(requests[2]!.tools.map((tool) => (tool as { name: string }).name)).not.toContain('task_plan_save');
    expect(requests[3]!.tools.map((tool) => (tool as { name: string }).name)).toContain('task_plan_save');
    expect(requests[4]!.messages.some((message) => message.role === 'tool' && message.content.includes('共 2 步'))).toBe(true);
    expect(gw.execute.mock.invocationCallOrder[3]).toBeLessThan(h.manager.saveTaskPlan.mock.invocationCallOrder[0]!);
    expect(webTools.fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('已完成的任务不会阻止后续新查询调用工具', async () => {
    const r = renderer();
    const h = history({ ...pendingPlan, status: 'completed' });
    const gw = gateway([
      { text: '', toolCalls: [{ id: 'fetch', name: WEB_FETCH_TOOL_NAME, arguments: '{\"url\":\"https://example.com/\"}' }] },
      { text: '新查询完成。' },
    ]);
    await make(gw, r, h).send('查询一个新网页 https://example.com/');
    expect(webTools.fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('新任务计划保存后立即替换旧任务，不需要二次确认', async () => {
    const r = renderer();
    const h = history({ ...pendingPlan, status: 'running' });
    const gw = gateway([
      { text: '', toolCalls: [{ id: 'help-task', name: 'help', arguments: '{"module":"task"}' }] },
      { text: '', toolCalls: [{ id: 'save', name: 'task_plan_save', arguments: JSON.stringify({
        title: '新任务', objective: '检查最近提交', steps: [{ id: 'inspect', description: '检查 Git 提交' }],
      }) }] },
      { text: '已开始执行新任务。' },
    ]);
    await make(gw, r, h).send('请创建一个任务：开始一项新的多步骤工作');
    expect(h.manager.saveTaskPlan).toHaveBeenCalledTimes(1);
    expect(h.getTaskPlan()?.title).toBe('新任务');
    expect(h.getTaskPlan()?.status).toBe('running');
  });

  it('同一会话的中断恢复自动进入任务模式，不依赖用户消息关键词', async () => {
    const r = renderer();
    const h = history({ ...pendingPlan, sessionId: 'session-1' });
    h.manager.getCurrentSession = vi.fn(() => ({ sessionId: 'session-1' } as never));
    const gw = gateway([{ text: '已从中断位置继续。' }]);

    await make(gw, r, h).send('继续访问');

    const request = (gw.execute as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { messages: Array<{ content: string }> };
    expect(request.messages.some((message) => message.content.includes('当前会话附加了以下任务档案'))).toBe(true);
    expect(r.appendPluginTraceStep).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'observe',
      detail: '已经处于任务模式，正在恢复当前任务',
    }));
  });

  it('旧版没有会话绑定的任务不会自动进入新会话', async () => {
    const r = renderer();
    const h = history({ ...pendingPlan, createdAt: 2 });
    h.manager.getCurrentSession = vi.fn(() => ({ sessionId: 'legacy-session' } as never));
    const gw = gateway([{ text: '已恢复。' }]);

    await make(gw, r, h).send('原始任务请求');

    const request = (gw.execute as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { messages: Array<{ content: string }> };
    expect(request.messages.some((message) => message.content.includes('当前执行任务'))).toBe(false);
  });

  it('新会话不会自动读取旧会话的未完成任务', async () => {
    const r = renderer();
    const h = history({ ...pendingPlan, status: 'running' });
    h.manager.getCurrentSession = vi.fn(() => ({ sessionId: 'session-2', messages: [] } as never));
    const gw = gateway([{ text: '继续执行当前任务。' }]);
    await make(gw, r, h).send('继续当前任务');
    const request = (gw.execute as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { messages: Array<{ content: string }> };
    expect(request.messages.some((message) => message.content.includes('当前执行任务'))).toBe(false);
    expect(r.appendPluginTraceStep).not.toHaveBeenCalledWith(expect.objectContaining({
      detail: '已经处于任务模式，正在恢复当前任务',
    }));
  });


});
