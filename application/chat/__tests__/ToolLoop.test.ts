/**
 * 通用 ToolLoop 契约测试
 *
 * chat / plugin 两个角色共用的唯一循环。锁住：
 * - 决策 → tool_calls → 观察回填 → 再决策 → 收敛
 * - 未知工具 / 执行器抛错都变观察，不让 loop 崩
 * - 动态 systemPrompt 替换 messages[0]
 * - 多模态 part 追加独立 user 消息、附件回收
 * - 观察按 CONTEXT_LIMITS 裁剪；轮数上限沿用 DEFAULT_PLUGIN_MAX_ATTEMPTS + 1
 */

import { describe, it, expect, vi } from 'vitest';
import { runToolLoop, type ToolKit } from '../ToolLoop';
import { CONTEXT_LIMITS } from '../ConversationPrompt';
import { DEFAULT_PLUGIN_MAX_ATTEMPTS } from '../../plugin/PluginConfig';
import { resetTaskUpgradeThresholdForTest, saveTaskUpgradeThreshold } from '../TaskUpgradeConfig';
import type { IModelGateway, ModelResult, ModelMessage } from '../../model/IModelGateway';

function gatewayWith(steps: ModelResult[]): IModelGateway & { calls: unknown[] } {
  const calls: unknown[] = [];
  let i = 0;
  return {
    calls,
    isReady: () => true,
    execute: vi.fn(async (req: unknown) => {
      calls.push(req);
      return steps[Math.min(i++, steps.length - 1)]!;
    }),
  } as unknown as IModelGateway & { calls: unknown[] };
}

const baseMessages = (): ModelMessage[] => [
  { role: 'system', content: '原始 system' },
  { role: 'user', content: '做点事' },
];

const echoKit = (overrides: Partial<ToolKit> = {}): ToolKit => ({
  tools: [
    { name: 'echo', description: '回显', parameters: { type: 'object', properties: { text: { type: 'string' } } } },
  ],
  executors: {
    echo: async (argsJson: string) => {
      const { text } = JSON.parse(argsJson) as { text?: string };
      return { observation: `观察到：${text ?? ''}`, ok: true, detail: `回显 ${text ?? ''}` };
    },
  },
  ...overrides,
});



describe('runToolLoop 按需开放模块工具', () => {
  it('help 返回模块规则后才在下一次模型请求开放工具，同批次调用不能越权', async () => {
    const save = vi.fn(async () => ({ observation: '任务已保存', ok: true, detail: '保存任务' }));
    const gw = gatewayWith([
      { text: '', truncated: false, toolCalls: [
        { id: 'h1', name: 'help', arguments: '{"module":"task"}' },
        { id: 's1', name: 'task_plan_save', arguments: '{"title":"未开放时不能执行"}' },
      ] },
      { text: '', truncated: false, toolCalls: [
        { id: 's2', name: 'task_plan_save', arguments: '{"title":"已开放后执行"}' },
      ] },
      { text: '完成', truncated: false },
    ]);
    const helpTool = { name: 'help', description: '查看模块帮助', parameters: { type: 'object' } };
    const taskTool = { name: 'task_plan_save', description: '创建任务', parameters: { type: 'object' } };
    const r = await runToolLoop({
      gateway: gw,
      tools: [helpTool],
      executors: {
        help: async () => ({ observation: '任务规则：只有用户明确要求才创建。', ok: true, detail: '查看任务帮助', preparatory: true, activateTools: [taskTool] }),
        task_plan_save: save,
      },
      maxTurns: 3,
    }, { messages: baseMessages() });

    const requests = gw.calls as Array<{ tools: Array<{ name: string }> }>;
    expect(requests[0]!.tools.map((tool) => tool.name)).toEqual(['help']);
    expect(requests[1]!.tools.map((tool) => tool.name)).toContain('task_plan_save');
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0]).toContain('已开放后执行');
    expect(r.reply).toBe('完成');
    expect(r.helpModules).toEqual(['task']);
  });
});

describe('runToolLoop 实时工具进度', () => {
  it('工具开始时立即发 running 事件，结束后发完成事件，决策计数仍按整轮计算', async () => {
    const events: Array<{ detail: string; status?: string }> = [];
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const kit = echoKit({ executors: { echo: async () => {
      await pending;
      return { observation: '写入完成', ok: true, detail: '写入完成' };
    } } });
    const gw = gatewayWith([
      { text: '', truncated: false, toolCalls: [
        { id: 'a', name: 'echo', arguments: '{}' },
        { id: 'b', name: 'echo', arguments: '{}' },
      ] },
      { text: '完成', truncated: false },
    ]);
    const running = runToolLoop({ gateway: gw, ...kit, source: 'plugin' }, {
      messages: baseMessages(),
      onTrace: (step) => events.push({ detail: step.detail, status: step.status }),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events.find((event) => event.status === 'running')?.detail).toContain('正在执行');
    release();
    const result = await running;
    expect(result.turns).toBe(2);
    expect(events.filter((event) => event.detail.includes('写入完成'))).toHaveLength(2);
  });
});

describe('runToolLoop 自动升级为任务', () => {
  it('设置为 off 后不会自动升级', async () => {
    resetTaskUpgradeThresholdForTest();
    saveTaskUpgradeThreshold(null);
    const onTaskUpgrade = vi.fn(async () => '不应触发');
    const gw = gatewayWith([
      { text: '', truncated: false, toolCalls: [{ id: 'a', name: 'echo', arguments: '{"text":"继续"}' }] },
      { text: '完成', truncated: false },
    ]);
    await runToolLoop({ gateway: gw, ...echoKit(), maxTurns: 3 }, {
      messages: baseMessages(),
      isTaskUpgradeRequested: () => false,
      onTaskUpgrade,
    });
    expect(onTaskUpgrade).not.toHaveBeenCalled();
    resetTaskUpgradeThresholdForTest();
  });

  it('达到可配置的实质决策阈值后自动调用任务升级回调', async () => {
    resetTaskUpgradeThresholdForTest();
    saveTaskUpgradeThreshold(1);
    const savePlan = vi.fn(async () => ({ observation: '任务计划已保存', ok: true, detail: '保存任务计划' }));
    const onTaskUpgrade = vi.fn(async (trigger?: 'user' | 'automatic') =>
      trigger === 'automatic' ? '【宿主通知：已达到自动升级阈值】请生成并保存任务计划。' : '用户升级');
    const gw = gatewayWith([
      { text: '', truncated: false, toolCalls: [{ id: 'a', name: 'echo', arguments: '{"text":"开始工作"}' }] },
      { text: '', truncated: false, toolCalls: [{ id: 'h', name: 'help', arguments: '{"module":"task"}' }] },
      { text: '', truncated: false, toolCalls: [{ id: 'p', name: 'task_plan_save', arguments: '{"title":"自动升级任务"}' }] },
      { text: '任务计划已保存，继续执行。', truncated: false },
    ]);
    const result = await runToolLoop({
      gateway: gw,
      source: 'plugin',
      maxTurns: 5,
      tools: [
        { name: 'echo', description: '回显', parameters: { type: 'object' } },
        { name: 'help', description: '查看模块规则', parameters: { type: 'object' } },
      ],
      executors: {
        echo: async () => ({ observation: '已完成一次实质动作', ok: true, detail: '实质动作完成' }),
        help: async () => ({
          observation: '任务规则：结合上下文生成计划。',
          ok: true,
          detail: '查看任务规则',
          preparatory: true,
          activateTools: [{ name: 'task_plan_save', description: '保存任务计划', parameters: { type: 'object' } }],
        }),
        task_plan_save: savePlan,
      },
    }, {
      messages: baseMessages(),
      isTaskUpgradeRequested: () => false,
      onTaskUpgrade,
    });

    expect(onTaskUpgrade).toHaveBeenCalledTimes(1);
    expect(onTaskUpgrade).toHaveBeenCalledWith('automatic');
    expect(savePlan).toHaveBeenCalledTimes(1);
    expect(result.reply).toContain('继续执行');
    expect(result.trace.some((step) => step.detail.includes('自动升级阈值'))).toBe(true);
    resetTaskUpgradeThresholdForTest();
  });
});

describe('runToolLoop 用户结束响应', () => {
  it('当前工具完成后不再发起下一次模型决策', async () => {
    const controller = new AbortController();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const executor = vi.fn(async () => {
      await pending;
      return { observation: '当前工具已完成', ok: true, detail: '工具完成' };
    });
    const gw = gatewayWith([
      { text: '', truncated: false, toolCalls: [{ id: 'a', name: 'echo', arguments: '{"text":"x"}' }] },
      { text: '不应再请求', truncated: false },
    ]);
    const running = runToolLoop({ gateway: gw, ...echoKit({ executors: { echo: executor } }) }, {
      messages: baseMessages(), signal: controller.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    release();
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    expect(executor).toHaveBeenCalledTimes(1);
    expect(gw.execute).toHaveBeenCalledTimes(1);
  });
});

describe('runToolLoop task plan batch boundary', () => {
  it('同一批次提交计划时拒绝执行其他工具', async () => {
    const savePlan = vi.fn(async () => ({ observation: '新任务已创建，可以开始执行', ok: true, detail: '保存计划' }));
    const destructive = vi.fn(async () => ({ observation: '文件已写入', ok: true, detail: '写入文件' }));
    const gw = gatewayWith([
      { text: '', truncated: false, toolCalls: [
        { id: 'p1', name: 'task_plan_save', arguments: '{"title":"任务"}' },
        { id: 'w1', name: 'file_write', arguments: '{"path":"a.ts"}' },
      ] },
      { text: '新任务已创建，下一轮继续执行。', truncated: false },
    ]);
    const r = await runToolLoop({
      gateway: gw, source: 'plugin', maxTurns: 2,
      tools: [
        { name: 'task_plan_save', description: '保存计划', parameters: { type: 'object' } },
        { name: 'file_write', description: '写文件', parameters: { type: 'object' } },
      ],
      executors: { task_plan_save: savePlan, file_write: destructive },
    }, { messages: baseMessages() });
    expect(savePlan).toHaveBeenCalledTimes(1);
    expect(destructive).not.toHaveBeenCalled();
    expect(r.reply).toContain('下一轮继续执行');
    expect(r.trace.some((step) => step.detail.includes('新任务创建后批次停止'))).toBe(true);
  });
});

describe('runToolLoop KV 分片单调用约束', () => {
  it('同一响应包含多个 output_append 时也整批拒绝', async () => {
    const append = vi.fn(async () => ({ observation: '已保存', ok: true, detail: '保存输出', preparatory: true }));
    const gw = gatewayWith([
      { text: '', truncated: false, toolCalls: [
        { id: 'a1', name: 'output_append', arguments: '{"taskId":"a","content":"1"}' },
        { id: 'a2', name: 'output_append', arguments: '{"taskId":"a","content":"2"}' },
      ] },
      { text: '', truncated: false, toolCalls: [
        { id: 'a3', name: 'output_append', arguments: '{"taskId":"a","content":"1"}' },
      ] },
      { text: '已完成', truncated: false },
    ]);
    const r = await runToolLoop({
      gateway: gw, source: 'plugin', maxTurns: 2,
      tools: [{ name: 'output_append', description: '写入', parameters: { type: 'object' } }],
      executors: { output_append: append },
    }, { messages: baseMessages() });
    expect(append).toHaveBeenCalledTimes(1);
    expect(r.reply).toBe('已完成');
    expect(r.turns).toBe(1);
    expect(r.trace.some((step) => step.detail.includes('多个分片写入'))).toBe(true);
  });

  it('同一响应包含多个 kv_write 时整批拒绝；逐个写入不占决策额度', async () => {
    const write = vi.fn(async () => ({
      observation: '已保存分块', ok: true, detail: '保存 handoffs/chunk', preparatory: true,
    }));
    const gw = gatewayWith([
      { text: '', truncated: false, toolCalls: [
        { id: 'w1', name: 'kv_write', arguments: '{"key":"a"}' },
        { id: 'w2', name: 'kv_write', arguments: '{"key":"b"}' },
      ] },
      { text: '', truncated: false, toolCalls: [
        { id: 'w3', name: 'kv_write', arguments: '{"key":"a"}' },
      ] },
      { text: '分片写入完成', truncated: false },
    ]);
    const r = await runToolLoop({
      gateway: gw,
      source: 'plugin',
      maxTurns: 2,
      tools: [{ name: 'kv_write', description: '写', parameters: { type: 'object' } }],
      executors: { kv_write: write },
    }, { messages: baseMessages() });

    expect(write).toHaveBeenCalledTimes(1);
    expect(r.reply).toBe('分片写入完成');
    expect(r.turns).toBe(1);
    expect(r.trace.some((step) => step.detail.includes('多个分片写入'))).toBe(true);
    const second = gw.calls[1] as { messages: ModelMessage[] };
    const rejectedAssistant = second.messages.findIndex((message) =>
      message.role === 'assistant' && 'tool_calls' in message && message.tool_calls?.length === 2,
    );
    expect(rejectedAssistant).toBeGreaterThanOrEqual(0);
    expect(second.messages.slice(rejectedAssistant + 1, rejectedAssistant + 3).map((message) => message.role))
      .toEqual(['tool', 'tool']);
  });
});

describe('runToolLoop 用户主动升级任务模式', () => {
  it('用户在工具执行期间点击升级：批次观察完整回填后创建任务并沿上下文继续', async () => {
    let requested = false;
    const kit = echoKit({ executors: { echo: async () => {
      requested = true;
      return { observation: '工具结果完整', ok: true, detail: '工具执行完成' };
    } } });
    const gw = gatewayWith([
      { text: '', truncated: false, toolCalls: [{ id: 'manual-1', name: 'echo', arguments: '{}' }] },
      { text: '已在任务模式下完成', truncated: false },
    ]);
    const onTaskUpgrade = vi.fn(async () => '【宿主通知】任务已创建，沿当前上下文继续');
    const result = await runToolLoop(
      { gateway: gw, ...kit, source: 'web', maxTurns: 10 },
      { messages: baseMessages(), isTaskUpgradeRequested: () => requested, onTaskUpgrade },
    );
    expect(result.reply).toBe('已在任务模式下完成');
    expect(onTaskUpgrade).toHaveBeenCalledOnce();
    expect(result.trace.some((step) => step.detail.includes('等待模型查看任务帮助并保存完整计划'))).toBe(true);
    const nextRequest = gw.calls[1] as { messages: ModelMessage[] };
    const roles = nextRequest.messages.map((message) => message.role);
    expect(roles).toContain('tool');
    expect(nextRequest.messages.some((message) => message.role === 'user' && typeof message.content === 'string' && message.content.includes('任务已创建'))).toBe(true);
  });

  it('用户在模型生成最终回复期间点击升级：保留该回复为上下文并继续', async () => {
    let requested = false;
    const gw = {
      calls: [] as unknown[],
      isReady: () => true,
      execute: vi.fn(async (req: unknown) => {
        gw.calls.push(req);
        if (gw.calls.length === 1) {
          requested = true;
          return { text: '先前生成的阶段性结论', truncated: false };
        }
        return { text: '升级后继续完成', truncated: false };
      }),
    } as unknown as IModelGateway & { calls: unknown[]; execute: ReturnType<typeof vi.fn> };
    const onTaskUpgrade = vi.fn(async () => '【宿主通知】任务已创建');
    const result = await runToolLoop(
      { gateway: gw, ...echoKit(), source: 'web', maxTurns: 10 },
      { messages: baseMessages(), isTaskUpgradeRequested: () => requested, onTaskUpgrade },
    );
    expect(result.reply).toBe('升级后继续完成');
    expect(onTaskUpgrade).toHaveBeenCalledOnce();
    const nextRequest = gw.calls[1] as { messages: ModelMessage[] };
    expect(nextRequest.messages.some((message) => message.role === 'assistant' && message.content === '先前生成的阶段性结论')).toBe(true);
    expect(nextRequest.messages.some((message) => message.role === 'user' && typeof message.content === 'string' && message.content.includes('任务已创建'))).toBe(true);
  });

  it('没有用户点击时绝不创建任务', async () => {
    const gw = gatewayWith([{ text: '直接完成', truncated: false }]);
    const onTaskUpgrade = vi.fn();
    const result = await runToolLoop(
      { gateway: gw, ...echoKit(), source: 'web', maxTurns: 10 },
      { messages: baseMessages(), isTaskUpgradeRequested: () => false, onTaskUpgrade },
    );
    expect(result.reply).toBe('直接完成');
    expect(onTaskUpgrade).not.toHaveBeenCalled();
  });
});

describe('runToolLoop 基本循环', () => {
  it('工具调用轮次撤销临时文本，只保留最终回答的流式输出', async () => {
    let call = 0;
    const gw = {
      isReady: () => true,
      execute: vi.fn(async (req: { onText?: (delta: string) => void }) => {
        call++;
        if (call === 1) {
          req.onText?.('临时内容');
          return { text: '', truncated: false, toolCalls: [{ id: 'c1', name: 'echo', arguments: '{}' }] };
        }
        req.onText?.('最终内容');
        return { text: '最终内容', truncated: false };
      }),
    } as unknown as IModelGateway;
    const onText = vi.fn();
    const onTextReset = vi.fn();
    const result = await runToolLoop({ gateway: gw, ...echoKit(), source: 'web' }, {
      messages: baseMessages(), onText, onTextReset,
    });
    expect(result.reply).toBe('最终内容');
    expect(onText.mock.calls).toEqual([['临时内容'], ['最终内容']]);
    expect(onTextReset).toHaveBeenCalledTimes(1);
  });

  it('无 tool_calls：一次决策直接收敛', async () => {
    const gw = gatewayWith([{ text: '你好', truncated: false }]);
    const r = await runToolLoop(
      { gateway: gw, ...echoKit(), source: 'plugin' },
      { messages: baseMessages() },
    );
    expect(r.reply).toBe('你好');
    expect(r.turns).toBe(1);
    expect(r.exhausted).toBe(false);
    expect(r.trace.map((s) => s.phase)).toEqual(['decision', 'final']);
    expect(r.trace[0]!.source).toBe('plugin');
  });

  it('工具调用输出被截断时不执行工具，也不把残缺 tool_calls 发给下一轮', async () => {
    const execute = vi.fn(async () => ({ observation: '不应执行', ok: true, detail: '不应执行' }));
    const gw = gatewayWith([{
      text: '', truncated: true,
      toolCalls: [{ id: 'broken', name: 'echo', arguments: '{\"text\":\"被截断' }],
    }]);
    const kit = echoKit({ executors: { echo: execute } });
    const r = await runToolLoop({ gateway: gw, ...kit, source: 'plugin' }, { messages: baseMessages() });
    expect(execute).not.toHaveBeenCalled();
    expect(gw.calls).toHaveLength(1);
    expect(r.reply).toContain('被截断');
    expect(r.trace.at(-1)?.ok).toBe(false);
  });

  it('tool_calls → tool 观察回填（tool_call_id 对齐）→ 再决策给最终文本', async () => {
    const gw = gatewayWith([
      {
        text: '', truncated: false,
        toolCalls: [{ id: 'c1', name: 'echo', arguments: '{"text":"甲"}' }],
      },
      { text: '完成', truncated: false },
    ]);
    const r = await runToolLoop(
      { gateway: gw, ...echoKit(), source: 'web' },
      { messages: baseMessages() },
    );
    expect(r.reply).toBe('完成');
    expect(r.turns).toBe(2);
    const second = gw.calls[1] as { messages: ModelMessage[] };
    const tail = second.messages.slice(-2);
    expect(tail[0]!.role).toBe('assistant');
    expect((tail[0] as { tool_calls?: unknown[] }).tool_calls).toHaveLength(1);
    expect(tail[1]!.role).toBe('tool');
    expect((tail[1] as { tool_call_id?: string }).tool_call_id).toBe('c1');
    expect(tail[1]!.content).toContain('观察到：甲');
    // 原始历史不污染
    expect(second.messages[0]).toEqual(baseMessages()[0]);
    expect(second.messages[1]).toEqual(baseMessages()[1]);
  });

  it('每轮都带 tools 声明，决策权在模型', async () => {
    const gw = gatewayWith([{ text: 'ok', truncated: false }]);
    const kit = echoKit();
    await runToolLoop({ gateway: gw, ...kit, source: 'plugin' }, { messages: baseMessages() });
    expect((gw.calls[0] as { tools: { name: string }[] }).tools.map((t) => t.name)).toEqual(['echo']);
  });

  it('未知工具名 → 观察告知可用工具，loop 继续', async () => {
    const gw = gatewayWith([
      { text: '', truncated: false, toolCalls: [{ id: 'c', name: 'nope', arguments: '{}' }] },
      { text: '改用正确工具', truncated: false },
    ]);
    const r = await runToolLoop(
      { gateway: gw, ...echoKit(), source: 'plugin' },
      { messages: baseMessages() },
    );
    const second = gw.calls[1] as { messages: ModelMessage[] };
    expect(String(second.messages.at(-1)!.content)).toContain('未知工具');
    expect(r.reply).toBe('改用正确工具');
  });

  it('执行器抛错 → 变成失败观察，不让 loop 崩', async () => {
    const gw = gatewayWith([
      { text: '', truncated: false, toolCalls: [{ id: 'c', name: 'echo', arguments: '{}' }] },
      { text: '仍给出回复', truncated: false },
    ]);
    const kit = echoKit({ executors: { echo: async () => { throw new Error('炸了'); } } });
    const r = await runToolLoop({ gateway: gw, ...kit, source: 'plugin' }, { messages: baseMessages() });
    expect(r.reply).toBe('仍给出回复');
    expect(r.trace.some((s) => s.phase === 'observe' && !s.ok)).toBe(true);
    const second = gw.calls[1] as { messages: ModelMessage[] };
    expect(String(second.messages.at(-1)!.content)).toContain('执行异常：炸了');
  });

  it('模型调用失败 → 明确回复 + 末步 ok=false', async () => {
    const gw = {
      isReady: () => true,
      execute: vi.fn(async () => { throw new Error('超时'); }),
    } as unknown as IModelGateway;
    const r = await runToolLoop(
      { gateway: gw, ...echoKit(), source: 'plugin' },
      { messages: baseMessages() },
    );
    expect(r.reply).toContain('模型调用失败：超时');
    expect(r.trace.at(-1)!.ok).toBe(false);
  });

  it('轮数上限沿用 DEFAULT_PLUGIN_MAX_ATTEMPTS+1，用尽标 exhausted', async () => {
    const always: ModelResult = {
      text: '', truncated: false,
      toolCalls: [{ id: 'c', name: 'echo', arguments: '{"text":"x"}' }],
    };
    const gw = gatewayWith([always]);
    const r = await runToolLoop(
      { gateway: gw, ...echoKit(), source: 'plugin' },
      { messages: baseMessages() },
    );
    expect(r.turns).toBe(DEFAULT_PLUGIN_MAX_ATTEMPTS + 1);
    expect(r.exhausted).toBe(true);
    expect(r.reply).toContain('最大决策次数');
  });

  it('显式 maxTurns 覆盖默认值', async () => {
    const always: ModelResult = {
      text: '', truncated: false,
      toolCalls: [{ id: 'c', name: 'echo', arguments: '{"text":"x"}' }],
    };
    const gw = gatewayWith([always]);
    const r = await runToolLoop(
      { gateway: gw, ...echoKit(), source: 'plugin', maxTurns: 2 },
      { messages: baseMessages() },
    );
    expect(r.turns).toBe(2);
    expect(gw.calls).toHaveLength(2);
  });
});

describe('runToolLoop 远程命令重复调用保护', () => {
  const repeatedCall = (id: string, args = '{"command":"grep same"}'): ModelResult => ({
    text: '', truncated: false,
    toolCalls: [{ id, name: 'remote_command_start', arguments: args }],
  });

  it('相同命令连续成功两次后复用有效观察，并给模型一次重新规划机会', async () => {
    const execute = vi.fn(async () => ({
      observation: '{"status":"completed","exitCode":0,"output":"same result"}',
      ok: true,
      detail: '命令完成',
    }));
    const gw = gatewayWith([
      repeatedCall('c1'),
      repeatedCall('c2', '{ "command": "grep same" }'),
      repeatedCall('c3'),
      { text: '已有结果足够，不再重复执行', truncated: false },
    ]);
    const onToolResult = vi.fn();
    const r = await runToolLoop({
      gateway: gw,
      source: 'web',
      maxTurns: 8,
      tools: [{ name: 'remote_command_start', description: '启动远程命令', parameters: { type: 'object' } }],
      executors: { remote_command_start: execute },
    }, { messages: baseMessages(), onToolResult });

    expect(execute).toHaveBeenCalledTimes(2);
    expect(onToolResult).toHaveBeenCalledTimes(2);
    expect(r.reply).toBe('已有结果足够，不再重复执行');
    const replanRequest = gw.calls[3] as { messages: ModelMessage[] };
    expect(String(replanRequest.messages.at(-1)?.content)).toContain('宿主控制：重复调用已拦截');
    expect(String(replanRequest.messages.at(-2)?.content)).toContain('same result');
  });

  it('忽略远程任务 ID 和时间戳变化；拦截时仍复用此前有效观察', async () => {
    let run = 0;
    const execute = vi.fn(async () => {
      run++;
      return {
        observation: JSON.stringify({
          id: `task-${run}`,
          state: 'completed',
          command: 'grep',
          exitCode: 0,
          outputBytes: 12,
          truncated: false,
          text: 'same output\n',
          createdAt: `2026-12-03T00:00:0${run}.000Z`,
          updatedAt: `2026-12-03T00:00:0${run}.001Z`,
          waitedMs: run,
          changed: true,
        }),
        ok: true,
        detail: '命令完成',
      };
    });
    const gw = gatewayWith([
      repeatedCall('c1'),
      repeatedCall('c2'),
      repeatedCall('c3'),
      { text: '根据已有输出继续分析', truncated: false },
    ]);
    const r = await runToolLoop({
      gateway: gw,
      source: 'web',
      maxTurns: 8,
      tools: [{ name: 'remote_command_start', description: '启动远程命令', parameters: { type: 'object' } }],
      executors: { remote_command_start: execute },
    }, { messages: baseMessages() });

    expect(execute).toHaveBeenCalledTimes(2);
    expect(r.reply).toBe('根据已有输出继续分析');
    const replanRequest = gw.calls[3] as { messages: ModelMessage[] };
    expect(String(replanRequest.messages.at(-1)?.content)).toContain('宿主控制：重复调用已拦截');
    expect(String(replanRequest.messages.at(-2)?.content)).toContain('same output');
  });

  it('远程命令的实际输出变化时不误判为相同结果', async () => {
    let run = 0;
    const execute = vi.fn(async () => ({
      observation: JSON.stringify({
        id: `task-${++run}`,
        state: 'completed',
        exitCode: 0,
        text: run === 2 ? 'new output' : 'same output',
        createdAt: `2026-12-03T00:00:0${run}.000Z`,
      }),
      ok: true,
      detail: '命令完成',
    }));
    const gw = gatewayWith([
      repeatedCall('c1'),
      repeatedCall('c2'),
      repeatedCall('c3'),
      { text: '完成', truncated: false },
    ]);
    await runToolLoop({
      gateway: gw,
      source: 'web',
      maxTurns: 8,
      tools: [{ name: 'remote_command_start', description: '启动远程命令', parameters: { type: 'object' } }],
      executors: { remote_command_start: execute },
    }, { messages: baseMessages() });

    expect(execute).toHaveBeenCalledTimes(3);
  });

  it('模型用完一次重新规划机会后仍重复相同命令，则立即停止本轮', async () => {
    const execute = vi.fn(async () => ({
      observation: 'same result',
      ok: true,
      detail: '命令完成',
    }));
    const gw = gatewayWith([
      repeatedCall('c1'),
      repeatedCall('c2'),
      repeatedCall('c3'),
      repeatedCall('c4'),
    ]);
    const r = await runToolLoop({
      gateway: gw,
      source: 'web',
      maxTurns: 8,
      tools: [{ name: 'remote_command_start', description: '启动远程命令', parameters: { type: 'object' } }],
      executors: { remote_command_start: execute },
    }, { messages: baseMessages() });

    expect(execute).toHaveBeenCalledTimes(2);
    expect(gw.calls).toHaveLength(4);
    expect(r.exhausted).toBe(true);
    expect(r.reply).toContain('仍再次发起相同的远程命令');
  });

  it('收到重新规划提示后改用不同参数，允许执行并继续完成任务', async () => {
    const execute = vi.fn(async (args: string) => ({
      observation: '结果：' + args,
      ok: true,
      detail: '命令完成',
    }));
    const gw = gatewayWith([
      repeatedCall('c1'),
      repeatedCall('c2'),
      repeatedCall('c3'),
      repeatedCall('c4', '{"command":"grep narrower"}'),
      { text: '已根据更精确的查询完成分析', truncated: false },
    ]);
    const r = await runToolLoop({
      gateway: gw,
      source: 'web',
      maxTurns: 8,
      tools: [{ name: 'remote_command_start', description: '启动远程命令', parameters: { type: 'object' } }],
      executors: { remote_command_start: execute },
    }, { messages: baseMessages() });

    expect(execute).toHaveBeenCalledTimes(3);
    expect(r.reply).toBe('已根据更精确的查询完成分析');
    expect(r.exhausted).toBe(false);
  });

  it('参数发生变化后允许再次执行；新一轮 loop 不继承旧轮熔断状态', async () => {
    const execute = vi.fn(async (args: string) => ({
      observation: '{"status":"completed","output":' + JSON.stringify(args) + '}',
      ok: true,
      detail: '命令完成',
    }));
    const gw = gatewayWith([
      repeatedCall('c1'),
      repeatedCall('c2'),
      repeatedCall('c3', '{"command":"grep changed"}'),
      { text: '完成', truncated: false },
    ]);
    await runToolLoop({
      gateway: gw,
      source: 'web',
      maxTurns: 8,
      tools: [{ name: 'remote_command_start', description: '启动远程命令', parameters: { type: 'object' } }],
      executors: { remote_command_start: execute },
    }, { messages: baseMessages() });
    expect(execute).toHaveBeenCalledTimes(3);

    const nextRun = gatewayWith([
      repeatedCall('new1'),
      { text: '新一轮完成', truncated: false },
    ]);
    const nextExecute = vi.fn(async () => ({ observation: 'new result', ok: true, detail: '完成' }));
    const next = await runToolLoop({
      gateway: nextRun,
      source: 'web',
      maxTurns: 3,
      tools: [{ name: 'remote_command_start', description: '启动远程命令', parameters: { type: 'object' } }],
      executors: { remote_command_start: nextExecute },
    }, { messages: baseMessages() });
    expect(nextExecute).toHaveBeenCalledTimes(1);
    expect(next.reply).toBe('新一轮完成');
  });
});

describe('runToolLoop system / 多模态 / 裁剪', () => {
  it('动态 systemPrompt 替换 messages[0]，每次 turn 都能拿最新值', async () => {
    const gw = gatewayWith([{ text: 'ok', truncated: false }]);
    let n = 0;
    const kit = echoKit({ systemPrompt: () => Promise.resolve(`动态 system ${++n}`) });
    await runToolLoop({ gateway: gw, ...kit, source: 'plugin' }, { messages: baseMessages() });
    const req = gw.calls[0] as { messages: ModelMessage[] };
    expect(req.messages[0]).toEqual({ role: 'system', content: '动态 system 1' });
  });

  it('没有 system 时补一条 system，不丢原有消息', async () => {
    const gw = gatewayWith([{ text: 'ok', truncated: false }]);
    await runToolLoop(
      {
        gateway: gw, ...echoKit({ systemPrompt: '补充的 system' }), source: 'plugin',
      },
      { messages: [{ role: 'user', content: '只有用户' }] },
    );
    const req = gw.calls[0] as { messages: ModelMessage[] };
    expect(req.messages[0]).toEqual({ role: 'system', content: '补充的 system' });
    expect(req.messages[1]).toEqual({ role: 'user', content: '只有用户' });
  });

  it('工具产出 parts → 追加独立多模态 user 消息，附件回收', async () => {
    const gw = gatewayWith([
      {
        text: '', truncated: false,
        toolCalls: [{ id: 'c1', name: 'echo', arguments: '{"text":"图"}' }],
      },
      { text: '看到了', truncated: false },
    ]);
    const kit = echoKit({
      executors: {
        echo: async () => ({
          observation: '读到图片', ok: true, detail: '回显图片',
          parts: [{ type: 'image', uri: 'data:image/png;base64,AAAA' }],
          attachment: {
            kind: 'image', label: 'a.png', mimeType: 'image/png',
            dataUri: 'data:image/png;base64,AAAA',
          },
        }),
      },
    });
    const r = await runToolLoop({ gateway: gw, ...kit, source: 'web' }, { messages: baseMessages() });
    const second = gw.calls[1] as { messages: ModelMessage[] };
    const appended = second.messages.at(-1)!;
    expect(appended.role).toBe('user');
    expect(Array.isArray(appended.content)).toBe(true);
    const parts = appended.content as Array<{ type: string }>;
    expect(parts[0]!.type).toBe('text');
    expect(parts[1]!.type).toBe('image');
    expect(r.attachments).toHaveLength(1);
    expect(r.attachments[0]!.kind).toBe('image');
  });

  it('超长观察按 maxCharsPerMessage 裁剪并给可见提示', async () => {
    const big = 'x'.repeat(CONTEXT_LIMITS.maxCharsPerMessage + 5000);
    const gw = gatewayWith([
      {
        text: '', truncated: false,
        toolCalls: [{ id: 'c', name: 'echo', arguments: '{}' }],
      },
      { text: 'done', truncated: false },
    ]);
    const kit = echoKit({
      executors: { echo: async () => ({ observation: big, ok: true, detail: '长观察' }) },
    });
    await runToolLoop({ gateway: gw, ...kit, source: 'plugin' }, { messages: baseMessages() });
    const second = gw.calls[1] as { messages: ModelMessage[] };
    const observation = String(second.messages.at(-1)!.content);
    expect(observation.length).toBeLessThanOrEqual(CONTEXT_LIMITS.maxCharsPerMessage);
    expect(observation).toContain('已截断');
  });

  it('超长 JSON 观察保持合法结构，并保留命令状态和分页元数据', async () => {
    const payload = JSON.stringify({
      status: 'completed',
      exitCode: 0,
      output: 'x'.repeat(CONTEXT_LIMITS.maxCharsPerMessage * 3),
      nextOffset: 240,
      totalBytes: 18800,
      truncated: false,
    });
    const gw = gatewayWith([
      { text: '', truncated: false, toolCalls: [{ id: 'json', name: 'echo', arguments: '{}' }] },
      { text: '已读取', truncated: false },
    ]);
    const kit = echoKit({
      executors: { echo: async () => ({ observation: payload, ok: true, detail: '远程命令结果' }) },
    });
    await runToolLoop({ gateway: gw, ...kit }, { messages: baseMessages() });
    const second = gw.calls[1] as { messages: ModelMessage[] };
    const observation = String(second.messages.at(-1)!.content);
    expect(observation.length).toBeLessThanOrEqual(CONTEXT_LIMITS.maxCharsPerMessage);
    const parsed = JSON.parse(observation) as Record<string, unknown>;
    expect(parsed.status).toBe('completed');
    expect(parsed.exitCode).toBe(0);
    expect(parsed.nextOffset).toBe(240);
    expect(parsed.totalBytes).toBe(18800);
    expect(parsed._observationTruncated).toBe(true);
    expect(String(parsed.output).length).toBeLessThan(CONTEXT_LIMITS.maxCharsPerMessage);
  });
});


describe('runToolLoop 修复延续（2026-11-14：两个预算不再合并）', () => {
  /** 前 fails 轮都提交源码且验收失败，最后一轮给最终文本 */
  const writeThenFinal = (fails: number): ModelResult[] => {
    const steps: ModelResult[] = [];
    for (let i = 0; i < fails; i++) {
      steps.push({
        text: '', truncated: false,
        toolCalls: [{ id: `c${i}`, name: 'plugin_write', arguments: '{"code":"x"}' }],
      });
    }
    steps.push({ text: '终于改对了', truncated: false });
    return steps;
  };

  /** 模拟插件工具集：每次提交都过不了确定性验收 */
  const repairKit = (): ToolKit => ({
    tools: [{ name: 'plugin_write', description: '提交源码', parameters: { type: 'object' } }],
    executors: {
      plugin_write: async () => ({
        observation: '输出不符合契约：缺少 score', ok: false,
        detail: '试算失败', repairable: true,
      }),
    },
  });

  it('确定性验收失败不占决策预算：连续失败后仍能收敛', async () => {
    const gw = gatewayWith(writeThenFinal(DEFAULT_PLUGIN_MAX_ATTEMPTS - 1));
    const r = await runToolLoop(
      { gateway: gw, ...repairKit(), source: 'plugin' },
      { messages: baseMessages() },
    );
    expect(r.reply).toBe('终于改对了');
    expect(r.exhausted).toBe(false);
    // 失败轮全部豁免，只有最后收敛那次算自主决策
    expect(r.turns).toBe(1);
  });

  it('连续失败不再被「连续延续封顶」误杀，只由总调用轮数 guard 兜底', async () => {
    const always: ModelResult = {
      text: '', truncated: false,
      toolCalls: [{ id: 'c', name: 'plugin_write', arguments: '{"code":"x"}' }],
    };
    const gw = gatewayWith([always]);
    const r = await runToolLoop(
      { gateway: gw, ...repairKit(), source: 'plugin' },
      { messages: baseMessages() },
    );
    expect(r.exhausted).toBe(true);
    expect(r.reply).toContain('总调用轮数上限');
    expect(r.reply).toContain('/llm repairs');
    expect(r.reply).not.toContain('最大决策次数');
    expect(r.reply).not.toContain('未推进到实质操作');
    const maxTurns = DEFAULT_PLUGIN_MAX_ATTEMPTS + 1;
    expect(gw.calls).toHaveLength(maxTurns * maxTurns);
  });

  it('未置位 repairable 的工具（chat/web 角色）行为完全不变', async () => {
    const always: ModelResult = {
      text: '', truncated: false,
      toolCalls: [{ id: 'c', name: 'echo', arguments: '{"text":"x"}' }],
    };
    const gw = gatewayWith([always]);
    const r = await runToolLoop(
      { gateway: gw, ...echoKit(), source: 'web' },
      { messages: baseMessages() },
    );
    expect(r.turns).toBe(DEFAULT_PLUGIN_MAX_ATTEMPTS + 1);
    expect(r.reply).toContain('最大决策次数');
  });
});


describe('runToolLoop 只读准备不占决策（2026-11-14：细粒度工具配粗粒度预算的修正）', () => {
  /** 只读工具每次都带 preparatory；状态变更工具不带 */
  const prepKit = (): ToolKit => ({
    tools: [
      { name: 'lookup', description: '只读查询', parameters: { type: 'object' } },
      { name: 'commit', description: '状态变更', parameters: { type: 'object' } },
    ],
    executors: {
      lookup: async () => ({ observation: '查到了', ok: true, detail: '只读查询', preparatory: true }),
      commit: async () => ({ observation: '已改', ok: true, detail: '状态变更' }),
    },
  });
  const step = (id: string, name: string): ModelResult => ({
    text: '', truncated: false,
    toolCalls: [{ id, name, arguments: '{}' }],
  });

  it('多步只读 + 状态变更 + 收敛：不再撞满决策上限', async () => {
    // 历史默认上限为 4 次决策时，这 4 次工具往返各计一次 → 撞满上限、拿不到最终答复；
    // 当前默认上限为 10 次。此用例验证 2 次只读作为延续不计数，只有 2 次状态变更计决策。
    const gw = gatewayWith([
      step('c1', 'lookup'), step('c2', 'lookup'),
      step('c3', 'commit'), step('c4', 'commit'),
      { text: '总分插件已修订并启用', truncated: false },
    ]);
    const r = await runToolLoop(
      { gateway: gw, ...prepKit(), source: 'plugin' },
      { messages: baseMessages() },
    );
    expect(r.exhausted).toBe(false);
    expect(r.reply).toBe('总分插件已修订并启用');
    expect(r.turns).toBe(3); // 2 次状态变更 + 收敛那次
  });

  it('连续只读准备不误杀：debug×3 全成功后仍能正常收敛（用户实测 trace 回归）', async () => {
    // 2026-11-15 用户贴的过程：list ✓ → write ✓ → debug×3 ✓ → 却报「最终失败」。
    // 旧版「连续延续封顶」在第 3 次 debug 就强停，模型没机会给最终答复。
    const gw = gatewayWith([
      step('c1', 'lookup'), step('c2', 'lookup'), step('c3', 'lookup'), step('c4', 'lookup'),
      { text: '验算都通过了，插件已建好', truncated: false },
    ]);
    const r = await runToolLoop(
      { gateway: gw, ...prepKit(), source: 'plugin' },
      { messages: baseMessages() },
    );
    expect(r.exhausted).toBe(false);
    expect(r.reply).toBe('验算都通过了，插件已建好');
    expect(r.turns).toBe(1); // 全是延续，一次实质动作都没有；收敛那次算第 1 个决策编号
    expect(gw.calls).toHaveLength(5);
  });

  it('修复与只读交替不误杀：收敛前不再被连续计数强停', async () => {
    const mixed: ToolKit = {
      tools: [
        { name: 'lookup', description: '只读', parameters: { type: 'object' } },
        { name: 'submit', description: '提交', parameters: { type: 'object' } },
      ],
      executors: {
        lookup: async () => ({ observation: '查', ok: true, detail: '只读', preparatory: true }),
        submit: async () => ({ observation: '不合格', ok: false, detail: '试算失败', repairable: true }),
      },
    };
    const gw = gatewayWith([
      step('c1', 'submit'), step('c2', 'lookup'),
      step('c3', 'submit'), step('c4', 'lookup'),
      { text: '终于改对了', truncated: false },
    ]);
    const r = await runToolLoop(
      { gateway: gw, ...mixed, source: 'plugin' },
      { messages: baseMessages() },
    );
    expect(r.exhausted).toBe(false);
    expect(r.reply).toBe('终于改对了');
    expect(r.turns).toBe(1);
    expect(gw.calls).toHaveLength(5);
  });

  it('未置位任何标记的工具（chat/web 角色）仍逐轮计决策，行为完全不变', async () => {
    const gw = gatewayWith([step('c', 'commit')]);
    const r = await runToolLoop(
      { gateway: gw, ...prepKit(), source: 'web' },
      { messages: baseMessages() },
    );
    expect(r.turns).toBe(DEFAULT_PLUGIN_MAX_ATTEMPTS + 1);
    expect(r.exhausted).toBe(true);
    expect(r.reply).toContain('最大决策次数');
  });
});


describe('runToolLoop 总调用轮数 guard（2026-11-15：删掉连续延续封顶后的唯一兜底）', () => {
  const alwaysPrep: ToolKit = {
    tools: [{ name: 'lookup', description: '只读', parameters: { type: 'object' } }],
    executors: {
      lookup: async () => ({ observation: '查', ok: true, detail: '只读', preparatory: true }),
    },
  };
  const callStep = (): ModelResult => ({
    text: '', truncated: false,
    toolCalls: [{ id: 'c', name: 'lookup', arguments: '{}' }],
  });

  it('纯只读无限循环 → 总调用轮数 guard 到顶，如实报「总调用轮数上限」', async () => {
    const gw = gatewayWith([callStep()]);
    const r = await runToolLoop(
      { gateway: gw, ...alwaysPrep, source: 'plugin' },
      { messages: baseMessages() },
    );
    const maxTurns = DEFAULT_PLUGIN_MAX_ATTEMPTS + 1;
    expect(r.exhausted).toBe(true);
    expect(r.reply).toContain('总调用轮数上限');
    expect(r.reply).toContain('/llm repairs');
    expect(r.reply).not.toContain('最大决策次数');
    expect(r.reply).not.toContain('未推进到实质操作');
    expect(r.reply).not.toContain('试算未通过');
    expect(gw.calls).toHaveLength(maxTurns * maxTurns);
  });

  it('未置位任何标记的工具（chat/web）仍逐轮计决策，行为完全不变', async () => {
    const gw = gatewayWith([{
      text: '', truncated: false,
      toolCalls: [{ id: 'c', name: 'echo', arguments: '{"text":"x"}' }],
    }]);
    const r = await runToolLoop(
      { gateway: gw, ...echoKit(), source: 'web' },
      { messages: baseMessages() },
    );
    expect(r.turns).toBe(DEFAULT_PLUGIN_MAX_ATTEMPTS + 1);
    expect(r.exhausted).toBe(true);
    expect(r.reply).toContain('最大决策次数');
  });

  it('实质动作达 maxTurns 仍报最大决策次数（不受 guard 影响）', async () => {
    const gw = gatewayWith([{
      text: '', truncated: false,
      toolCalls: [{ id: 'c', name: 'echo', arguments: '{"text":"x"}' }],
    }]);
    const r = await runToolLoop(
      { gateway: gw, ...echoKit(), source: 'plugin' },
      { messages: baseMessages() },
    );
    expect(r.turns).toBe(DEFAULT_PLUGIN_MAX_ATTEMPTS + 1);
    expect(r.exhausted).toBe(true);
    expect(r.reply).toContain('最大决策次数');
  });
});


/**
 * 回归（2026-11-16）：宿主注入链接通过 ToolOutcome.actionLink 汇总到
 * ToolLoopResult，供 ChatUseCase 直接渲染 + 落历史；模型回复文本里不含链接。
 */
describe('runToolLoop actionLink（宿主注入链接）', () => {
  it('工具产出的 actionLink 汇总进结果，取本轮最后一个', async () => {
    const gw = gatewayWith([
      { text: '', toolCalls: [{ id: 'c1', name: 'nav', arguments: '{}' }], truncated: false },
      { text: '引导语', truncated: false },
    ]);
    const kit: ToolKit = {
      tools: [{ name: 'nav', description: '', parameters: { type: 'object' } }],
      executors: {
        nav: async () => ({
          observation: '宿主已放好链接', ok: true, detail: '指路',
          actionLink: { url: '/puzzle/index.html?type=x&difficulty=3K', label: '做题' },
        }),
      },
    };
    const r = await runToolLoop({ gateway: gw, ...kit }, { messages: baseMessages() });
    expect(r.reply).toBe('引导语');
    expect(r.actionLink).toEqual({
      url: '/puzzle/index.html?type=x&difficulty=3K', label: '做题',
    });
  });

  it('工具没产出 actionLink 时结果里不带该字段', async () => {
    const r = await runToolLoop(
      { gateway: gatewayWith([{ text: '纯闲聊', truncated: false }]), ...echoKit() },
      { messages: baseMessages() },
    );
    expect(r.actionLink).toBeUndefined();
  });
});
