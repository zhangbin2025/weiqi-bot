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

function history(initialPlan: TaskPlan | null = null, previousPlan: TaskPlan | null = null) {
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
    getCurrentSession: vi.fn(() => null),
    getCurrentTaskPlan: vi.fn(async () => taskPlan),
    setCurrentTaskPlanStatus: vi.fn(async (status: TaskPlan['status']) => {
      if (taskPlan) taskPlan = { ...taskPlan, status };
      return taskPlan;
    }),
    saveTaskPlan: vi.fn(async (draft: { title: string; objective: string; analysis?: string; steps: TaskPlan['steps']; verification?: string[] }) => {
      taskPlan = {
        id: taskPlan?.id ?? 'task-saved', version: (taskPlan?.version ?? 0) + 1,
        title: draft.title, objective: draft.objective, analysis: draft.analysis ?? '',
        steps: draft.steps.map((step) => ({ ...step, status: 'pending' as const })),
        verification: draft.verification ?? [], status: 'proposed', createdAt: 1, updatedAt: 2,
      };
      return taskPlan;
    }),
    getCurrentTaskExecutionTrace: vi.fn(async () => []),
    appendTaskExecutionEvent: vi.fn(async () => undefined),
    continueLatestTaskFromPreviousSession: vi.fn(async () => {
      if (previousPlan) taskPlan = { ...previousPlan, status: 'in_progress' };
      else if (taskPlan) taskPlan = { ...taskPlan, status: 'in_progress' };
      return taskPlan;
    }),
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

function make(gw: IModelGateway, r: ReturnType<typeof renderer>, h = history()) {
  return new ChatUseCase(gw, h.manager, r, undefined, () => 'chat', webTools);
}

describe('ChatUseCase: chat 角色的网络智能体接线', () => {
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
    expect(r.beginPluginTrace).toHaveBeenCalledWith(expect.stringContaining('访问过程'));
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
    expect(names).toContain('plugin_list');
    expect(names.filter((n) => n.startsWith('plugin_'))).toEqual(['plugin_list']);
    expect(names).toContain('task_plan_save');
    expect(names).toContain('task_plan_step_update');
    expect(req.messages[0].content).toContain('你是插件开发智能体');
    expect(req.messages[0].content).toContain('保存计划不代表获得执行授权');
  });

  const pendingPlan: TaskPlan = {
    id: 'task-1', version: 1, title: '修改项目', objective: '完成代码改造', analysis: '先检查再修改',
    steps: [{ id: 'inspect', description: '检查代码', status: 'pending' }],
    verification: ['运行单测'], status: 'proposed', createdAt: 1, updatedAt: 1,
  };

  it('只有明确确认语句才批准计划，并把计划作为执行上下文注入模型', async () => {
    const r = renderer();
    const h = history(pendingPlan);
    const gw = gateway([{ text: '开始检查项目。' }]);
    await make(gw, r, h).send('好的，开始做吧');
    expect(h.manager.setCurrentTaskPlanStatus).toHaveBeenNthCalledWith(1, 'approved', undefined);
    expect(h.manager.setCurrentTaskPlanStatus).toHaveBeenNthCalledWith(2, 'in_progress', undefined);
    const request = (gw.execute as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { messages: Array<{ content: string }> };
    expect(request.messages[1]!.content).toContain('已确认任务计划');
    expect(request.messages[1]!.content).toContain('修改项目');
  });

  it('「好的」不会批准待确认计划', async () => {
    const r = renderer();
    const h = history(pendingPlan);
    const gw = gateway([{ text: '如果要执行，请明确确认。' }]);
    await make(gw, r, h).send('好的');
    expect(h.manager.setCurrentTaskPlanStatus).not.toHaveBeenCalled();
    expect(h.getTaskPlan()?.status).toBe('proposed');
  });

  it('新消息不会自动继承同会话旧任务的执行授权', async () => {
    const r = renderer();
    const h = history({ ...pendingPlan, status: 'in_progress' });
    const gw = gateway([{ text: '最近一次提交主要修改了任务计划授权逻辑。' }]);
    await make(gw, r, h).send('查看 git 最后一次提交，说说改了什么');
    expect(h.manager.setCurrentTaskPlanStatus).not.toHaveBeenCalled();
    const request = (gw.execute as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { messages: Array<{ content: string }> };
    expect(request.messages.some((message) => message.content.includes('已确认任务计划'))).toBe(false);
    expect(request.messages.some((message) => message.content.includes('【任务隔离】'))).toBe(true);
  });

  it('旧的待确认计划不会阻止新消息执行只读查询', async () => {
    const r = renderer();
    const h = history(pendingPlan);
    const gw = gateway([
      { text: '', toolCalls: [{ id: 'fetch', name: WEB_FETCH_TOOL_NAME, arguments: '{"url":"https://example.com/"}' }] },
      { text: '网页查询完成。' },
    ]);
    await make(gw, r, h).send('读取这个网页 https://example.com/');
    expect(webTools.fetchImpl).toHaveBeenCalledTimes(1);
    expect(h.manager.setCurrentTaskPlanStatus).not.toHaveBeenCalled();
  });

  it('同会话只有明确请求继续时才恢复未完成计划', async () => {
    const r = renderer();
    const h = history({ ...pendingPlan, status: 'in_progress' });
    const gw = gateway([{ text: '我会从未完成步骤继续。' }]);
    await make(gw, r, h).send('继续上次任务');
    const request = (gw.execute as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { messages: Array<{ content: string }> };
    expect(request.messages.some((message) => message.content.includes('已确认任务计划'))).toBe(true);
  });

  it('新会话明确请求继续上次任务时，接入已保存计划', async () => {
    const r = renderer();
    const h = history(null, { ...pendingPlan, status: 'in_progress' });
    const gw = gateway([{ text: '我会从未完成步骤继续。' }]);
    await make(gw, r, h).send('继续上次任务');
    expect(h.manager.continueLatestTaskFromPreviousSession).toHaveBeenCalledTimes(1);
    const request = (gw.execute as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { messages: Array<{ content: string }> };
    expect(request.messages[1]!.content).toContain('已确认任务计划');
  });


  it('远程重启命令没有本轮任务计划授权时由宿主拦截', async () => {
    const r = renderer();
    const h = history({ ...pendingPlan, status: 'in_progress' });
    const execute = vi.fn(async () => ({ observation: '已重启', ok: true, detail: '重启服务' }));
    const remoteKit: ToolKit = {
      tools: [{ name: 'remote_command_start', description: '启动远程命令', parameters: { type: 'object' } }],
      executors: { remote_command_start: execute },
    };
    const gw = gateway([
      { text: '', toolCalls: [{ id: 'restart', name: 'remote_command_start', arguments: JSON.stringify({ command: 'npm run dev:restart' }) }] },
      { text: '这项操作需要先确认任务计划。' },
    ]);
    const uc = new ChatUseCase(gw, h.manager, r, undefined, () => 'remote', webTools,
      undefined, undefined, undefined, undefined, async () => remoteKit);
    await uc.send('查看最近一次提交');
    expect(execute).not.toHaveBeenCalled();
  });

  it('用户本轮确认任务计划后允许计划内的远程重启命令', async () => {
    const r = renderer();
    const h = history(pendingPlan);
    const execute = vi.fn(async () => ({ observation: '已重启', ok: true, detail: '重启服务' }));
    const remoteKit: ToolKit = {
      tools: [{ name: 'remote_command_start', description: '启动远程命令', parameters: { type: 'object' } }],
      executors: { remote_command_start: execute },
    };
    const gw = gateway([
      { text: '', toolCalls: [{ id: 'restart', name: 'remote_command_start', arguments: JSON.stringify({ command: 'npm run dev:restart' }) }] },
      { text: '服务已重启。' },
    ]);
    const uc = new ChatUseCase(gw, h.manager, r, undefined, () => 'remote', webTools,
      undefined, undefined, undefined, undefined, async () => remoteKit);
    await uc.send('确认执行');
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('模型保存计划后，下一轮工具调用仍被待确认闸门阻止', async () => {
    const r = renderer();
    const h = history();
    const gw = gateway([
      { text: '', toolCalls: [{ id: 'plan', name: 'task_plan_save', arguments: JSON.stringify({
        title: '更新代码', objective: '完成代码更新', steps: [{ id: 'edit', description: '修改文件' }],
      }) }] },
      { text: '', toolCalls: [{ id: 'fetch', name: WEB_FETCH_TOOL_NAME, arguments: '{"url":"https://example.com/"}' }] },
      { text: '方案已保存，等待你确认。' },
    ]);
    await make(gw, r, h).send('请先讨论并规划这个多步骤修改');
    expect(h.manager.saveTaskPlan).toHaveBeenCalledTimes(1);
    expect(webTools.fetchImpl).not.toHaveBeenCalled();
    const secondRequest = (gw.execute as ReturnType<typeof vi.fn>).mock.calls[1]![0] as { messages: Array<{ role: string; content: string }> };
    expect(secondRequest.messages.some((message) => typeof message.content === 'string' && message.content.includes('当前任务计划仍待用户确认'))).toBe(true);
    expect(h.getTaskPlan()?.status).toBe('proposed');
  });

});
