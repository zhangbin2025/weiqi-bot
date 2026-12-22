/**
 * 通用 tool-calling agent loop
 * @module application/chat/ToolLoop
 *
 * 形状遵循 OpenAI / Anthropic 通用 tool-calling 规范：
 *   tools 声明能力 → 模型自主决定是否 tool_calls → 宿主执行工具 →
 *   role:'tool' 回填观察 → 再决策 → 直到模型给出最终文本或轮数用尽。
 *
 * 决策权在模型：宿主不预先编排「第几步该做什么」，只提供工具集合与观察通道。
 * 新增能力 = 往 tools[] 登记一个声明 + 往 executors{} 登记一个执行器，
 * 不改循环本身。这是「闲聊」与「插件开发」共用的唯一引擎：
 * 两个角色的差别只是挂哪套 tools / 注入哪段 system / trace 用什么标题。
 *
 * 2026-11-13 的多模态约定（沿用，不改协议形状）：
 * 图片 / 原生 PDF 的 base64 不能塞进 role:'tool' 的字符串，工具执行后若
 * 产出 parts，loop 在观察之后追加一条多模态 user 消息；附件收集进结果
 * 供上层落历史，支持多轮追问。
 *
 * 数值口径（全部沿用已有、可追溯的来源，不新造常量）：
 * - 自主决策轮数上限：DEFAULT_PLUGIN_MAX_ATTEMPTS + 1（maxTurns，见 PluginConfig.ts；
 *   可用 `/llm repairs` 配置）。只有「实质动作」才计一次自主决策：
 *   状态变更工具 / 普通工具 / 未知工具 / 最终文本。
 * - 延续（不占决策预算）：确定性验收失败后的重写(ToolOutcome.repairable) 与
 *   只读准备工具的观察(ToolOutcome.preparatory)。这两类只是「同一次决策里没产生
 *   实质动作」的轮次，不推进 decisions。标准 tool-calling 把一个意图摊成多步工具往返，
 *   不豁免的话第一次开发就会被只读准备动作吃光 maxTurns。
 *   chat/web 角色的工具从不置位这两个标记，逐字沿用「每轮一次决策」的旧行为。
 * - 总调用轮数 guard：maxTurns × maxTurns。唯一作用是防止豁免后无限循环，
 *   来源明说：还原旧架构「外层最多 maxTurns 个粗粒度动作 × 每个动作内最多
 *   maxTurns 次模型调用（含 codegen 修复）」的实际预算规模；随 /llm repairs 联动，
 *   不是扫验证集挑的经验值。到顶如实报「总调用轮数上限」，不谎报「未推进到实质操作」。
 *   ⚠️ 不要再加「连续 N 次延续就封顶」：合理的多步只读迭代次数不可预知，
 *   任何固定 N 都会误杀（2026-11-15 实测 debug×3 全成功却被判打转、报最终失败）。
 * - 工具观察文本裁剪：CONTEXT_LIMITS.maxCharsPerMessage（防止单次工具回灌过大）
 * - 历史消息与附件不按消息数量/字符预算裁剪；真实上下文容量由模型端点判定
 */

import type {
  IModelGateway, ModelMessage, ModelToolCall, ModelToolDefinition, ModelPart,
} from '../model/IModelGateway';
import type { PluginTraceStep } from '@domain/plugin/types';
import type { ChatAttachment } from './ChatAttachment';
import { CONTEXT_LIMITS } from './ConversationPrompt';
import { DEFAULT_PLUGIN_MAX_ATTEMPTS } from '../plugin/PluginConfig';
import { loadTaskUpgradeThreshold } from './TaskUpgradeConfig';
import { beginLLMTrace, appendLLMTrace, finishLLMTrace } from './ToolLoopTraceStore';

/** 一次工具执行的统一形状。失败一律变成 observation 回喂，不抛给 loop。 */
export interface ToolOutcome {
  /** 回填给模型的观察文本（role:'tool'） */
  observation: string;
  /** 是否成功（用于过程块标记 ok） */
  ok: boolean;
  /** 一行人话摘要（过程块显示） */
  detail: string;
  /** 需要追加的多模态 user 消息片段 */
  parts?: ModelPart[];
  /** 需要落历史的附件 */
  attachment?: ChatAttachment;
  /** 生成的文件作为 assistant 消息附件，而不是挂到 user 输入消息。 */
  assistantAttachment?: ChatAttachment;
  /** 本轮涉及的完整源码，交给过程块「查看本轮代码」展示（可选） */
  code?: string;
  /**
   * 宿主注入的展示链接（如做题页带筛选参数）。由 ChatUseCase 直接交给
   * renderMessage 的 actionUrl/actionText 并落历史，不经过模型回复文本。
   * 结构化数据不交给模型复述，避免多轮会话里被历史里的旧链接污染。
   */
  actionLink?: { url: string; label: string };
  /**
   * 宿主生成的结构化 markdown 展示块（数据旁路通道）。
   * 与 actionLink 一样由 ChatUseCase 直接交给渲染层并落历史，绝不回填给模型：
   * runToolLoop 只把 outcome.observation 追加进 messages，本字段不进任何 role:'tool'。
   */
  displayMarkdown?: string;
  /**
   * 本轮观察是一次「确定性验收失败」（模型提交的源码没过试算，需重写）。
   * 语义：这是同一次自主决策的延续，不计入决策轮数上限；连续失败次数由
   * loop 按 maxTurns - 1（= maxAttempts）封顶。仅插件工具集在试算失败时置位，
   * 其它工具 / 其它角色一律不置位，避免在共用引擎里悄悄改变 chat 的行为。
   */
  repairable?: boolean;
  /**
   * 本轮观察来自「只读准备工具」（plugin_list/show/history/debug 这类只查不改的动作）。
   * 语义：标准 tool-calling 下一个意图会串多步只读查询，它们不是独立的自主决策，
   * 与 repairable 一样计为同一次决策的延续，不占决策预算（共用连续延续上限）。
   * 仅插件工具集的只读工具置位；状态变更工具与 chat/web 工具一律不置位。
   */
  preparatory?: boolean;
  /** 只在下一次模型请求开放的工具；当前同批次调用仍按请求前的工具集校验。 */
  activateTools?: ModelToolDefinition[];
}

/** 工具执行器：入参是端点给的字符串，由实现自行 JSON.parse */
export type ToolExecutor = (argsJson: string) => Promise<ToolOutcome>;

/** 一套可挂到 loop 上的能力：声明 + 执行器 + 角色 system */
export interface ToolKit {
  tools: ModelToolDefinition[];
  executors: Record<string, ToolExecutor>;
  /** 静态文本或每轮动态生成（插件清单要实时读工件存储） */
  systemPrompt?: string | (() => Promise<string>);
  /** 按需帮助模块；其中工具定义仅在 help(module) 后开放。 */
  helpModules?: Record<string, { content: string | (() => Promise<string>); tools?: ModelToolDefinition[] }>;
  /** 可选：覆盖默认自主决策轮数上限（沿用 /llm repairs 配置时由插件系统传入） */
  maxTurns?: number;
}

export interface ToolLoopDeps {
  gateway: IModelGateway;
  tools: ModelToolDefinition[];
  executors: Record<string, ToolExecutor>;
  /** 有值时替换/补上 messages 里的 system 消息 */
  systemPrompt?: string | (() => Promise<string>);
  /** trace 的来源标签，供展示层区分过程块 */
  source?: PluginTraceStep['source'];
  /** 自主决策轮数上限；不传用 DEFAULT_PLUGIN_MAX_ATTEMPTS + 1。修复/只读延续不占此预算 */
  maxTurns?: number;
  /**
   * 可选：模型调用抛错时，是否把它**原样抛给调用方**而不是转成一条失败回复。
   * 默认不传 → 逐字沿用旧行为（所有错误都变 observation 文本，loop 不抛）。
   * 宿主需要将上下文超限转换为新建会话提示时注入，只对该类错误返回 true；
   * 其它错误仍照旧吞掉，不影响闲聊 / 插件开发的既有行为。
   */
  rethrow?: (error: unknown) => boolean;
}

export interface ToolLoopRequest {
  /** 已含 system + 历史 + 当前句的完整消息数组 */
  messages: ModelMessage[];
  onTrace?: (step: PluginTraceStep) => void;
  /** 模型流式文本增量；只用于前台聊天回复。 */
  onText?: (delta: string) => void;
  onToolCallProgress?: (name: string, argumentsSoFar: string) => void;
  /** 工具真实执行完成后回调；可用于持久化任务执行记录。 */
  onToolResult?: (name: string, argumentsJson: string, outcome: ToolOutcome) => Promise<void> | void;
  /** 用户主动或阈值自动触发升级时，由宿主准备任务升级说明。 */
  onTaskUpgrade?: (trigger?: 'user' | 'automatic') => Promise<string | void> | string | void;
  /** 查询用户是否已点击当前访问过程的升级按钮。 */
  isTaskUpgradeRequested?: () => boolean;
  /** 当前模型响应最终转为工具调用时，撤销该轮可能已输出的临时文本。 */
  onTextReset?: () => void;
  /** 用户结束当前消息响应；正在执行的工具完成后不再启动后续工具/模型请求。 */
  signal?: AbortSignal;
}

export interface ToolLoopResult {
  reply: string;
  /** 完整过程记录（含未展示的步骤），不写会话历史 */
  trace: PluginTraceStep[];
  /** 本轮工具产出的宿主注入链接（取最后一个），不写会话历史文本 */
  actionLink?: { url: string; label: string };
  /** 本轮工具产出的宿主展示块（取最后一个），不进模型上下文、不写 content */
  displayMarkdown?: string;
  /** 本轮工具读到的资源附件，交给上层落到用户消息上（多轮追问） */
  attachments: ChatAttachment[];
  /** 本轮生成并交付给用户的文件附件。 */
  assistantAttachments: ChatAttachment[];
  /** 本轮成功执行 help 加载的模块 ID；来自宿主执行结果，不从文本推断。 */
  helpModules?: string[];
  /** 实际决策轮数 */
  turns: number;
  /** 是否因轮数用尽而终止（模型未给出最终文本） */
  exhausted: boolean;
}

/** JSON 观察先解析再裁剪，避免破坏结构或丢失分页元数据。 */
function clipObservation(text: string): string {
  const limit = CONTEXT_LIMITS.maxCharsPerMessage;
  if (text.length <= limit) return text;
  let parsed: unknown;
  try { parsed = JSON.parse(text) as unknown; }
  catch {
    const tail = '\n\n[观察内容超过单条消息字符上限，后段已截断；如需其余部分请换更精确的资源或分页读取]';
    return text.slice(0, Math.max(0, limit - tail.length)) + tail;
  }
  const root: Record<string, unknown> = Array.isArray(parsed)
    ? { data: parsed }
    : parsed && typeof parsed === 'object'
      ? parsed as Record<string, unknown>
      : { value: parsed };
  root['_observationTruncated'] = true;
  root['_observationOriginalLength'] = text.length;
  const metadataKey = /^(?:nextOffset|totalBytes|outputBytes|offset|limit|hasMore|truncated|exitCode|status|ok|success|taskId|commandId|total|count|page|pages)$/i;
  type Leaf = { parent: Record<string, unknown> | unknown[]; key: string | number; original: string };
  const leaves: Leaf[] = [];
  const visit = (value: unknown, parent: Record<string, unknown> | unknown[], key: string | number, keyName: string): void => {
    if (typeof value === 'string') {
      if (value.length && !metadataKey.test(keyName)) leaves.push({ parent, key, original: value });
      return;
    }
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, value, index, String(index)));
    } else {
      for (const [childKey, child] of Object.entries(value as Record<string, unknown>)) {
        if (!metadataKey.test(childKey)) visit(child, value as Record<string, unknown>, childKey, childKey);
      }
    }
  };
  for (const [key, value] of Object.entries(root)) {
    if (key !== '_observationTruncated' && key !== '_observationOriginalLength' && !metadataKey.test(key)) {
      visit(value, root, key, key);
    }
  }

  const readLeaf = (leaf: Leaf): string => Array.isArray(leaf.parent)
    ? String(leaf.parent[Number(leaf.key)] ?? '')
    : String((leaf.parent as Record<string, unknown>)[String(leaf.key)] ?? '');
  const writeLeaf = (leaf: Leaf, value: string): void => {
    if (Array.isArray(leaf.parent)) leaf.parent[Number(leaf.key)] = value;
    else (leaf.parent as Record<string, unknown>)[String(leaf.key)] = value;
  };
  let output = JSON.stringify(root);
  while (output.length > limit && leaves.length) {
    leaves.sort((a, b) => readLeaf(b).length - readLeaf(a).length);
    const leaf = leaves.shift()!;
    const current = readLeaf(leaf);
    const marker = '…[正文截断，原长 ' + leaf.original.length + ' 字符]';
    const keep = Math.max(0, current.length - (output.length - limit) - marker.length - 8);
    writeLeaf(leaf, current.slice(0, keep) + marker);
    output = JSON.stringify(root);
  }
  if (output.length <= limit) return output;

  // 极端情况下元数据本身也超限：逐个保留能放入预算的根级状态/分页字段，
  // 最后始终返回合法 JSON（不能再对 JSON 做字符串 slice）。
  const compact: Record<string, unknown> = {
    _observationTruncated: true,
    _observationOriginalLength: text.length,
  };
  for (const [key, value] of Object.entries(root)) {
    if (!metadataKey.test(key) || key === 'truncated') continue;
    const candidate = { ...compact, [key]: value };
    if (JSON.stringify(candidate).length <= limit - 100) compact[key] = value;
  }
  compact['notice'] = '观察 JSON 元数据超过单条消息上限，已仅保留可识别的状态与分页字段';
  return JSON.stringify(compact);
}

/** 规范化 JSON 参数，避免空格或对象键顺序不同导致漏判重复调用。 */
function toolCallSignature(name: string, argumentsJson: string): string {
  try {
    const normalize = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(normalize);
      if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value as Record<string, unknown>)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, item]) => [key, normalize(item)]));
      }
      return value;
    };
    return name + ': ' + JSON.stringify(normalize(JSON.parse(argumentsJson) as unknown));
  } catch {
    return name + ': ' + argumentsJson.trim();
  }
}

/**
 * 生成工具观察的语义指纹。远程 command_start 每次都会创建新任务，
 * id / 时间戳 / 等待耗时等字段自然变化，但这些字段不代表命令结果有进展。
 * 只对远程命令启动工具忽略这组已确认的易变元数据；命令状态、退出码、
 * 输出文本及分页信息仍参与比较，避免把真实不同的结果误判为重复。
 */
function toolObservationSignature(name: string, observation: string): string {
  if (!/(?:^|_)command_start$/.test(name)) return observation;
  try {
    const parsed: unknown = JSON.parse(observation);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return observation;
    const volatileKeys = new Set(['id', 'createdAt', 'updatedAt', 'waitedMs', 'changed']);
    const normalize = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(normalize);
      if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value as Record<string, unknown>)
          .filter(([key]) => !volatileKeys.has(key))
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, item]) => [key, normalize(item)]));
      }
      return value;
    };
    return JSON.stringify(normalize(parsed));
  } catch {
    return observation;
  }
}

function unknownToolObservation(name: string, tools: ModelToolDefinition[]): string {
  return `未知工具「${name}」。当前可用工具：${tools.map((t) => t.name).join('、')}。`;
}

/**
 * 跑一次完整的 agent turn。
 *
 * 历史消息由调用方用 buildConversationMessages 构造（完整历史），本函数只在
 * 内存里往后追加 assistant(tool_calls) / tool 观察 / 多模态 user 消息；
 * 这些中间消息**不落会话历史**。工具读到的资源通过 attachments 返回。
 */
export async function runToolLoop(
  deps: ToolLoopDeps,
  req: ToolLoopRequest,
): Promise<ToolLoopResult> {
  const messages: ModelMessage[] = [...req.messages];
  const trace: PluginTraceStep[] = [];
  const attachments: ChatAttachment[] = [];
  const assistantAttachments: ChatAttachment[] = [];
  const helpModules = new Set<string>();
  const source = deps.source ?? 'web';
  const throwIfAborted = (): void => {
    if (req.signal?.aborted) throw new DOMException('当前响应已结束', 'AbortError');
  };
  const maxTurns = deps.maxTurns ?? Math.max(1, DEFAULT_PLUGIN_MAX_ATTEMPTS) + 1;
  let activeTools = [...deps.tools];

  // 角色 system：动态生成一次即可，后续轮次靠工具观察带新状态（标准 loop 语义）
  if (deps.systemPrompt) {
    const text = typeof deps.systemPrompt === 'function'
      ? await deps.systemPrompt()
      : deps.systemPrompt;
    if (messages.length > 0 && messages[0]!.role === 'system') {
      messages[0] = { role: 'system', content: text };
    } else {
      messages.unshift({ role: 'system', content: text });
    }
  }

  const push = (attempt: number, phase: string, ok: boolean, detail: string, code?: string, extra?: Pick<PluginTraceStep, 'toolName' | 'arguments' | 'observation' | 'durationMs'>): void => {
    const step: PluginTraceStep = { source, attempt, phase, ok, detail, ...extra };
    if (code) step.code = code;
    trace.push(step);
    try { req.onTrace?.(step); } catch { /* 纯展示，单步失败不影响主流程 */ }
  };

  // 本轮工具产出的宿主注入链接 / 展示块；取最后一个（同一轮多次以最后一次为准）
  let actionLink: ToolLoopResult['actionLink'];
  let displayMarkdown: ToolLoopResult['displayMarkdown'];
  const done = (reply: string, turns: number, exhausted: boolean): ToolLoopResult =>
    ({ reply, trace, attachments, assistantAttachments, turns, exhausted,
      ...(helpModules.size ? { helpModules: [...helpModules] } : {}),
      ...(actionLink ? { actionLink } : {}),
      ...(displayMarkdown ? { displayMarkdown } : {}) });

  const upgradeTask = async (attempt: number, trigger: 'user' | 'automatic'): Promise<boolean> => {
    if (taskUpgradeAttempted || !req.onTaskUpgrade) return false;
    if (trigger === 'user' && req.isTaskUpgradeRequested?.() !== true) return false;
    taskUpgradeAttempted = true;
    let notice: string | void;
    try {
      notice = await req.onTaskUpgrade(trigger);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      appendLLMTrace(traceId, { type: trigger === 'automatic' ? 'automatic_task_upgrade' : 'user_task_upgrade', modelCalls, decisions, upgraded: false, error: reason });
      push(attempt, 'observe', false, `任务升级失败，继续当前执行：${reason}`);
      return false;
    }
    if (!notice?.trim()) return false;
    messages.push({ role: 'user', content: notice });
    appendLLMTrace(traceId, { type: trigger === 'automatic' ? 'automatic_task_upgrade' : 'user_task_upgrade', modelCalls, decisions, upgraded: true, threshold: trigger === 'automatic' ? taskUpgradeThreshold : undefined });
    const alreadyInTaskMode = notice.includes('当前请求已经处于任务模式');
    push(attempt, 'observe', true, alreadyInTaskMode
      ? '当前请求已经处于任务模式，无需重复升级'
      : trigger === 'automatic'
        ? `已达到自动升级阈值（${taskUpgradeThreshold} 次实质决策），等待模型生成并保存任务计划`
        : '用户已授权升级，等待模型查看任务帮助并保存完整计划');
    return true;
  };

  // 总调用轮数 guard：唯一防无限循环的硬约束，来源见头部口径（maxTurns × maxTurns）。
  // decisions 只数「实质动作」；repairable/preparatory 是同一次决策的延续，不推进 decisions，
  // 也不再累加任何「连续次数」——合理的只读迭代次数不可预知，固定封顶会误杀。
  const maxModelCalls = maxTurns * maxTurns;
  let decisions = 0;
  let modelCalls = 0;
  const traceId = beginLLMTrace({ source, maxTurns, maxModelCalls: maxTurns * maxTurns, startedAt: new Date().toISOString(), tools: activeTools.map((tool) => tool.name) });
  // 每次只记录自上次模型请求以来新增的消息；按顺序拼接即可还原完整上下文，避免重复存储整段历史。
  let traceMessageCursor = 0;
  // 只熔断同一轮内连续、成功且结果完全相同的重复调用。
  let lastSuccessfulTool: { signature: string; observationSignature: string; observation: string; repeats: number } | undefined;
  let repeatGuardPending: string | undefined;
  let taskUpgradeAttempted = false;
  const taskUpgradeThreshold = loadTaskUpgradeThreshold();

  while (decisions < maxTurns) {
    throwIfAborted();
    modelCalls++;
    if (modelCalls > maxModelCalls) {
      push(decisions + 1, 'final', false,
        `已达到总调用轮数上限（${maxModelCalls}），未得到最终回复`);
      appendLLMTrace(traceId, { type: 'guard', modelCalls, decisions, reason: 'max_model_calls', limit: maxModelCalls });
      finishLLMTrace(traceId, { modelCalls, decisions, exhausted: true, reply: '总调用轮数上限' });
      return done(
        `已达到总调用轮数上限（${maxModelCalls}，可用 /llm repairs 调整）。`
        + `请缩小问题或稍后重试。`,
        decisions + 1,
        true,
      );
    }

    const decisionNo = decisions + 1;
    push(decisionNo, 'decision', true, `第 ${decisionNo}/${maxTurns} 次决策：调用模型`);
    const requestTools = [...activeTools];
    const requestStartedAt = Date.now();
    appendLLMTrace(traceId, { type: 'model_request', modelCall: modelCalls, decision: decisionNo, at: new Date().toISOString(), messageCount: messages.length, messagesDelta: messages.slice(traceMessageCursor), tools: activeTools.map((tool) => tool.name) });
    traceMessageCursor = messages.length;

    let result;
    try {
      result = await deps.gateway.execute({
        task: 'chat.reply',
        messages,
        tools: requestTools,
        ...(requestTools.length === 0 ? { options: { jsonMode: false } } : {}),
        ...(req.onText ? { onText: req.onText } : {}),
        ...(req.onToolCallProgress ? { onToolCallProgress: req.onToolCallProgress } : {}),
        ...(req.signal ? { signal: req.signal } : {}),
      });
      throwIfAborted();
    } catch (error) {
      if (req.signal?.aborted) throw error;
      // 只有显式注入了 rethrow 且它认这个错误才冒泡（供外层转换为新建会话提示）；
      // 缺省 / 其它错误仍转成一条失败回复，与旧版逐字一致。
      if (deps.rethrow?.(error)) {
        const reason = error instanceof Error ? error.message : String(error);
        appendLLMTrace(traceId, { type: 'model_error', modelCall: modelCalls, decision: decisionNo, durationMs: Date.now() - requestStartedAt, error: reason, rethrown: true });
        finishLLMTrace(traceId, { modelCalls, decisions, exhausted: false, error: reason, rethrown: true });
        throw error;
      }
      const reason = error instanceof Error ? error.message : String(error);
      appendLLMTrace(traceId, { type: 'model_error', modelCall: modelCalls, decision: decisionNo, durationMs: Date.now() - requestStartedAt, error: reason });
      finishLLMTrace(traceId, { modelCalls, decisions: decisionNo, exhausted: false, error: reason });
      push(decisionNo, 'decision', false, `模型调用失败：${reason}`);
      return done(`模型调用失败：${reason}`, decisionNo, false);
    }

    const calls = result.toolCalls ?? [];
    appendLLMTrace(traceId, { type: 'model_response', modelCall: modelCalls, decision: decisionNo, durationMs: Date.now() - requestStartedAt, text: result.text, truncated: result.truncated, toolCalls: calls.map((call) => ({ id: call.id, name: call.name, arguments: call.arguments })) });
    if (calls.length > 0) {
      // 工具调用轮次不是面向用户的最终回答；若兼容端点同时发出了文本，撤销临时展示。
      try { req.onTextReset?.(); } catch { /* 纯展示回调不能影响 agent loop */ }
    }
    // finish_reason=length 表示本轮输出不完整；tool arguments 可能只是 JSON 前缀。
    // 绝不能执行，也不能把残缺 assistant(tool_calls) 写回上下文再请求下一轮，
    // 否则既可能产生半份业务数据，也会让 OpenAI 兼容端点因 tool_call 未闭合而 400。
    if (result.truncated && calls.length > 0) {
      appendLLMTrace(traceId, { type: 'stop', reason: 'truncated_tool_call', modelCalls, decisions: decisionNo });
      finishLLMTrace(traceId, { modelCalls, decisions: decisionNo, exhausted: false, reason: 'truncated_tool_call' });
      push(decisionNo, 'decision', false, '模型工具调用输出达到 token 上限，参数可能不完整，已停止执行');
      return done(
        '模型生成的工具参数被截断，未执行任何本轮工具，也未保存不完整数据。请提高模型输出预算，或缩小本次处理材料后重试。',
        decisionNo,
        false,
      );
    }
    if (calls.length === 0) {
      if (!taskUpgradeAttempted && req.isTaskUpgradeRequested?.() === true && req.onTaskUpgrade) {
        if (result.text?.trim()) messages.push({ role: 'assistant', content: result.text });
        if (await upgradeTask(decisionNo, 'user')) {
          if (decisions >= maxTurns) decisions = maxTurns - 1;
          continue;
        }
      }
      // 保留既有文案「未访问网络」：闲聊角色的 trace 断言依赖它，
      // 通用 loop 里同样成立（没有 tool_calls 就没访问任何工具/资源）。
      appendLLMTrace(traceId, { type: 'final', modelCalls, decisions: decisionNo, reply: result.text });
      finishLLMTrace(traceId, { modelCalls, decisions: decisionNo, exhausted: false, reply: result.text });
      push(decisionNo, 'final', true, '模型给出最终回复，未访问网络');
      return done(result.text, decisionNo, false);
    }

    // 防御不遵守 parallel_tool_calls=false 的兼容端点：分片写工具必须逐次请求，
    // 否则 UI 只能等整批 tool_calls 返回后才展示进度。
    const sequentialWriteNames = new Set(['kv_write', 'output_append']);
    const parallelWrites = calls.filter((call) => sequentialWriteNames.has(call.name));
    if (parallelWrites.length > 1) {
      messages.push({ role: 'assistant', content: result.text, tool_calls: calls });
      for (const call of calls) {
        messages.push({
          role: 'tool',
          content: sequentialWriteNames.has(call.name)
            ? `本次响应包含多个 ${call.name}，宿主已拒绝整批写入。请一次模型响应只调用一个分片写工具，等待回执后再写下一块。`
            : '本次响应因包含多个分片写入已整体拒绝执行，请在下一次响应中只发出一个工具调用。',
          tool_call_id: call.id,
        });
      }
      appendLLMTrace(traceId, { type: 'parallel_write_rejected', decision: decisionNo, tools: calls.map((call) => call.name) });
      push(decisionNo, 'observe', false, '检测到同一响应包含多个分片写入工具，已拒绝整批执行；请逐块写入');
      continue;
    }

    // 把 assistant 的 tool_calls 原样放进消息，端点要求它后面跟逐条 tool 观察
    messages.push({
      role: 'assistant',
      content: result.text,
      tool_calls: calls,
    });

    let allContinuation = true;
    let duplicateReplanRequired = false;
    for (const call of calls) {
      throwIfAborted();
      // 先把执行中状态推给 UI；它是临时展示事件，不写入最终 trace / 模型上下文。
      try {
        req.onTrace?.({
          source, attempt: decisionNo, phase: 'observe', ok: true,
          detail: `${call.name}：正在执行…`, status: 'running',
          toolName: call.name, arguments: call.arguments,
        });
      } catch { /* 纯展示，不能影响工具执行 */ }
      // 创建新任务的同一批次中，其他工具一律不执行；下一轮基于新任务继续。
      const taskSaveWasAvailable = requestTools.some((tool) => tool.name === 'task_plan_save');
      const blockedByPendingPlan = taskSaveWasAvailable
        && calls.some((item) => item.name === 'task_plan_save')
        && call.name !== 'task_plan_save';
      const signature = toolCallSignature(call.name, call.arguments);
      // 目前仅对远程命令启动类工具启用：普通查询/插件只读步骤可能合理地重复。
      const repeatGuardEligible = /(?:^|_)command_start$/.test(call.name);
      const repeatedUnchanged = repeatGuardEligible && !blockedByPendingPlan
        && lastSuccessfulTool?.signature === signature
        && lastSuccessfulTool.repeats >= 2;
      const repeatedAgainAfterWarning = repeatedUnchanged && repeatGuardPending === signature;
      let outcome: ToolOutcome;
      const toolStartedAt = Date.now();
      const duplicateBlocked = repeatedUnchanged;
      if (blockedByPendingPlan) {
        outcome = { observation: '新任务已创建。为避免同一批次越过任务边界，本批次其他工具调用已停止；请在下一轮继续执行新任务。', ok: false, detail: '新任务创建后批次停止' };
      } else if (duplicateBlocked) {
        // 用此前有效观察补齐 tool_call 协议；重复拦截本身是循环控制事件，不是工具执行错误。
        outcome = {
          observation: lastSuccessfulTool!.observation,
          ok: true,
          detail: '重复调用未执行，已复用此前有效结果',
          preparatory: true,
        };
        repeatGuardPending = signature;
        appendLLMTrace(traceId, {
          type: 'duplicate_call_blocked', modelCall: modelCalls, decision: decisionNo,
          tool: call.name, arguments: call.arguments,
          replanOpportunity: !repeatedAgainAfterWarning,
        });
      } else {
        if (repeatGuardPending && repeatGuardPending !== signature) repeatGuardPending = undefined;
        outcome = await runOneTool(call, requestTools, deps.executors);
        if (outcome.ok) {
          const observationSignature = toolObservationSignature(call.name, outcome.observation);
          if (lastSuccessfulTool?.signature === signature && lastSuccessfulTool.observationSignature === observationSignature) {
            lastSuccessfulTool.repeats++;
            lastSuccessfulTool.observation = outcome.observation;
          } else {
            lastSuccessfulTool = { signature, observationSignature, observation: outcome.observation, repeats: 1 };
          }
        } else {
          lastSuccessfulTool = undefined;
        }
      }
      if (call.name === 'help' && outcome.ok) {
        try {
          const args = JSON.parse(call.arguments) as { module?: unknown };
          if (typeof args.module === 'string') helpModules.add(args.module);
        } catch { /* 无法解析的 help 参数不能产生模块记录 */ }
      }
      if (!duplicateBlocked) {
        try { await req.onToolResult?.(call.name, call.arguments, outcome); } catch { /* 执行日志失败不能影响工具结果 */ }
        appendLLMTrace(traceId, { type: 'tool_result', modelCall: modelCalls, decision: decisionNo, tool: call.name, arguments: call.arguments, ok: outcome.ok, detail: outcome.detail, observation: outcome.observation, continuation: outcome.repairable ? 'repairable' : outcome.preparatory ? 'preparatory' : 'substantive' });
      }
      push(decisionNo, 'observe', outcome.ok, `${call.name}：${outcome.detail}`, outcome.code, {
        toolName: call.name, arguments: call.arguments, observation: outcome.observation, durationMs: Date.now() - toolStartedAt,
      });
      if (outcome.activateTools?.length) {
        const known = new Set(activeTools.map((tool) => tool.name));
        activeTools.push(...outcome.activateTools.filter((tool) => !known.has(tool.name)));
      }
      if (outcome.actionLink) actionLink = outcome.actionLink;
      if (outcome.displayMarkdown) displayMarkdown = outcome.displayMarkdown;
      messages.push({
        role: 'tool',
        content: clipObservation(outcome.observation),
        tool_call_id: call.id,
      });
      if (repeatedAgainAfterWarning) {
        const reason = '模型在获得一次重新规划机会后，仍再次发起相同的远程命令。宿主已停止本轮，未执行这次重复命令；此前有效命令结果已保留在上下文中。请重新发起任务或调整请求。';
        appendLLMTrace(traceId, { type: 'stop', reason: 'repeated_tool_call', modelCalls, decisions, tool: call.name });
        finishLLMTrace(traceId, { modelCalls, decisions, exhausted: true, reason: 'repeated_tool_call' });
        push(decisionNo, 'final', false, reason);
        return done(reason, decisionNo, true);
      }
      if (duplicateBlocked) duplicateReplanRequired = true;
      if (outcome.parts && outcome.parts.length > 0) {
        const intro = `[工具 ${call.name} 返回的资源，请结合上面的观察阅读]`;
        messages.push({ role: 'user', content: [{ type: 'text', text: intro }, ...outcome.parts] });
      }
      if (outcome.attachment) attachments.push(outcome.attachment);
      if (outcome.assistantAttachment) assistantAttachments.push(outcome.assistantAttachment);
      // 只要有一个工具是实质动作，这一轮就计一次自主决策。
      if (!outcome.repairable && !outcome.preparatory) allContinuation = false;
    }

    // 用户点击升级后，只在整批 tool_call 及其观察消息完整回填后切换任务。
    const upgradedByUser = await upgradeTask(decisionNo, 'user');
    // 等本批次所有 tool_call 都收到对应 tool 观察后，再追加控制消息，保持协议消息顺序合法。
    if (duplicateReplanRequired) {
      messages.push({
        role: 'user',
        content: '【宿主控制：重复调用已拦截】这次远程命令没有再次执行。上面的 tool 结果是此前两次执行得到的有效结果。你现在只有这一次重新规划机会：不要再发起相同工具和相同参数；请基于已有结果继续分析，必要时改用不同参数或不同读取方式，或者直接给用户结论。',
      });
    }
    if (!allContinuation) decisions++;
    if (!taskUpgradeAttempted && taskUpgradeThreshold !== null && decisions >= taskUpgradeThreshold && decisions < maxTurns) {
      await upgradeTask(decisionNo, 'automatic');
    }
    if (upgradedByUser && decisions >= maxTurns) decisions = maxTurns - 1;
    appendLLMTrace(traceId, { type: 'decision_accounting', modelCall: modelCalls, decision: decisionNo, counted: !allContinuation, decisionsAfter: decisions, continuationReason: allContinuation ? 'all_tools_are_repair_or_preparatory' : 'at_least_one_substantive_tool' });
    // 达到配置阈值后只自动升级一次；用户点击升级仍可提前触发。
    // 延续轮：decisions 不动，观察已回填，下一轮模型可继续调工具或给最终答复。
  }

  appendLLMTrace(traceId, { type: 'stop', reason: 'max_decisions', modelCalls, decisions: maxTurns, limit: maxTurns });
  finishLLMTrace(traceId, { modelCalls, decisions: maxTurns, exhausted: true, reason: 'max_decisions' });
  push(maxTurns, 'final', false, `已达决策轮数上限（${maxTurns} 轮），未得到最终回复`);
  return done(
    `已达到本轮最大决策次数（${maxTurns} 次），未能给出最终答案。请缩小问题或稍后重试。`,
    maxTurns,
    true,
  );
}

async function runOneTool(
  call: ModelToolCall, tools: ModelToolDefinition[], executors: Record<string, ToolExecutor>,
): Promise<ToolOutcome> {
  const isAvailable = tools.some((tool) => tool.name === call.name);
  const executor = isAvailable ? executors[call.name] : undefined;
  if (!executor) {
    return {
      observation: unknownToolObservation(call.name, tools),
      ok: false,
      detail: `未知工具 ${call.name}`,
    };
  }
  try {
    return await executor(call.arguments);
  } catch (error) {
    // 执行器理论上都自己把失败变观察；这里是最后一层保险，绝不让 loop 崩掉
    const reason = error instanceof Error ? error.message : String(error);
    return {
      observation: `工具 ${call.name} 执行异常：${reason}`,
      ok: false,
      detail: `执行异常：${reason}`,
    };
  }
}
