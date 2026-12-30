/**
 * OpenAI 兼容的 Chat Completions 客户端
 * @module infrastructure/llm/OpenAICompatibleClient
 *
 * 两条链路共用底层 request()：
 * - chat()：功能助手 / 意图解析用的纯文本补全（保持原样，对空 content 抛错）。
 * - chatWithTools()：标准 tool-calling agent loop 用。模型可以只返回
 *   tool_calls 而没有 content，这是合法响应，不能按「空内容」判失败。
 *
 * 400 降级（reasoning_effort / json_mode 不被端点支持时去掉重试一次）
 * 由 request() 统一处理，两条链路共享。
 *
 * 2026-11-13：content 从 string 扩成 string | WireContentPart[]，支持图片
 * （image_url + data URI）与原生 PDF（file + file_data）。tool 消息仍保持
 * 纯文本：端点普遍不接受 role='tool' 里的多模态 part，观察文本单独走 text。
 *
 * LLM 与普通业务请求共用 localStorage 中的远程 URL 代理地址；代理端透传
 * POST、Authorization 和 body，并返回 CORS 响应头。
 */

import { buildChatCompletionsUrl, DEFAULT_LLM_TIMEOUT_MS } from './LLMCredentialStore';
import { buildProxyRequestUrl, wrapWithRemoteProxy } from '../config/WebProxyOverride';
import { emitTokenUsage } from '../../application/token/TokenUsageSink';
import { normalizeTokenValue } from '../../application/token/TokenUsageStats';

/** OpenAI content part（多模态）。形状由 MultimodalTranslator 统一构造。 */
export type WireContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }
  | { type: 'file'; file: { file_data: string; filename: string } };

/** 工具声明（OpenAI tools[].function 形状） */
export interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    /** JSON Schema 对象，直接透传给端点 */
    parameters: Record<string, unknown>;
  };
}

/** 模型发起的一次工具调用 */
export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    /** 端点是字符串；这里原样透传，由上层 JSON.parse */
    arguments: string;
  };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  /** 纯文本或多模态 part 数组（user / system 可用数组；tool 观察保持字符串） */
  content: string | WireContentPart[];
  /** role='assistant' 且模型发起工具调用时带 */
  tool_calls?: ToolCall[];
  /** role='tool' 时必带，与 ToolCall.id 对应 */
  tool_call_id?: string;
}

/** 一次纯文本补全的结果 */
export interface ChatResult {
  content: string;
  /** finish_reason=length：推理模型可能只是思考过程被掐断，content 仍可能完整 */
  truncated: boolean;
}

/** 一次带工具能力的补全结果 */
export interface ToolChatResult {
  /** 最终回复文本；模型仍在调工具时为空串 */
  content: string;
  /** 本轮模型发起的工具调用；没有则为 undefined */
  toolCalls?: ToolCall[];
  truncated: boolean;
}

export interface OpenAICompatibleConfig {
  baseUrl: string;
  apiKey: string;
  model?: string;
  /** 超时（毫秒），默认 300s（多模态及推理请求可能较慢） */
  timeoutMs?: number;
  /**
   * 单次补全 token 预算，默认 4096。
   * 推理模型的 reasoning_content 与 content 共享预算，1024 常被思考过程吃光
   * 导致 content 为空、finish_reason=length（真截断）。调 timeout 无用。
   */
  maxTokens?: number;
  /** 是否关闭推理模型的思考过程，默认 true（发 reasoning_effort: 'none'） */
  disableThinking?: boolean;
  /**
   * 调用用途标签（仅用于 token 统计分组，不发给端点）。
   * 网关传 req.task（chat.reply / chat.title / skill.route …），
   * 意图识别传 'intent'。缺省 'unspecified'。
   */
  task?: string;
  /** App 本地代理入口；App 请求先远程包装，再交由本地 AssetServer 转发。 */
  proxyUrl?: string;
}

/** request() 的公共返回，两条链路各自投影成自己的结果类型 */
interface CompletionPayload {
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  choices?: Array<{
    message?: {
      content?: string | null | WireContentPart[];
      reasoning_content?: string;
      tool_calls?: Array<{ id?: string; type?: string; function?: { name?: string; arguments?: string } }>;
    };
    finish_reason?: string;
  }>;
}

interface RawCompletion {
  content: string;
  toolCalls?: ToolCall[];
  reasoningContent?: string;
  truncated: boolean;
}

export class OpenAICompatibleClient {
  /** 原始端点（未经 /proxy 改写），token 记录里用它标识端点，避免 provider 全变成代理域名 */
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly maxTokens: number;
  private readonly disableThinking: boolean;
  /** new URL(baseUrl).host；标准解析，解析失败回落 'unknown' */
  private readonly provider: string;
  private readonly task: string;
  private readonly proxyUrl: string | undefined;

  constructor(config: OpenAICompatibleConfig) {
    this.endpoint = buildChatCompletionsUrl(config.baseUrl);
    this.apiKey = config.apiKey;
    // 不再兜底任何默认模型：各家 ID 不同，写死会直接 400 invalid model
    this.model = config.model || '';
    this.timeoutMs = config.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
    this.maxTokens = config.maxTokens ?? 4096;
    this.disableThinking = config.disableThinking ?? true;
    this.task = config.task ?? 'unspecified';
    this.proxyUrl = config.proxyUrl;
    try {
      this.provider = new URL(config.baseUrl).host || 'unknown';
    } catch {
      this.provider = 'unknown';
    }
  }

  /**
   * 纯文本补全。功能助手与意图解析走这里，行为保持原样：
   * content 为空一律抛错（推理模型被掐断 / 只给思考过程 / 空回复）。
   *
   * @param jsonMode 是否要求严格 JSON 输出。意图解析需要（默认 true）；
   *   对话模式传 false，否则模型会被逼着吐 JSON。
   */
  async chat(
    messages: ChatMessage[],
    options?: { jsonMode?: boolean },
    onText?: (delta: string) => void,
    signal?: AbortSignal,
  ): Promise<ChatResult> {
    const raw = await this.request(messages, options?.jsonMode ?? true, this.disableThinking, undefined, onText, undefined, signal);
    const content = raw.content;
    if (!content.trim()) {
      if (raw.truncated) {
        throw new Error(
          'LLM 思考过程占满了 token 预算，未输出正式回复；' +
          '请用 /llm maxtokens 8192 调大，或 /llm model 换非推理模型',
        );
      }
      if (raw.reasoningContent) {
        throw new Error('LLM 只返回了思考过程，未给出结果（建议换非推理模型）');
      }
      throw new Error('LLM 返回内容为空');
    }
    // truncated 只作为标记透传：推理模型常是 reasoning_content 被掐断而
    // content 里的 JSON 已完整，先交给上层解析，别在这里误杀
    return { content, truncated: raw.truncated };
  }

  /**
   * 标准 tool-calling 补全。与 chat() 的区别只有一个：模型只返回
   * tool_calls、content 为空是合法的中间状态，不能当失败。
   *
   * jsonMode 固定不启用 —— response_format=json_object 与 tool_calls 冲突，
   * 这是 OpenAI 协议约束，不是兼容性兜底。
   */
  async chatWithTools(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    onText?: (delta: string) => void,
    onToolCallProgress?: (name: string, argumentsSoFar: string) => void,
    signal?: AbortSignal,
  ): Promise<ToolChatResult> {
    const raw = await this.request(messages, false, this.disableThinking, tools, onText, onToolCallProgress, signal);
    return {
      content: raw.content,
      ...(raw.toolCalls ? { toolCalls: raw.toolCalls } : {}),
      truncated: raw.truncated,
    };
  }

  /**
   * 读取 OpenAI-compatible SSE。兼容端点若忽略 stream 并返回普通 JSON，
   * 则回退解析完整响应并一次性发出文本，避免破坏旧端点兼容性。
   */
  private async readStreamingResponse(
    response: Response,
    onText: (delta: string) => void,
    onToolCallProgress?: (name: string, argumentsSoFar: string) => void,
  ): Promise<CompletionPayload> {
    const contentType = response.headers?.get('content-type')?.toLowerCase() ?? '';
    if (!contentType.includes('text/event-stream') || !response.body) {
      const payload = await response.json() as CompletionPayload;
      const content = payload.choices?.[0]?.message?.content;
      const text = typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content.filter((part): part is { type: 'text'; text: string } => part.type === 'text')
            .map((part) => part.text).join('')
          : '';
      if (text) {
        try { onText(text); } catch { /* UI 回调不能影响模型响应 */ }
      }
      return payload;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let reasoningContent = '';
    let finishReason: string | undefined;
    let usage: CompletionPayload['usage'];
    const toolCalls = new Map<number, {
      id?: string;
      type?: string;
      function: { name: string; arguments: string };
    }>();

    const consumeEvent = (event: string): void => {
      const data = event.split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (!data || data === '[DONE]') return;
      let chunk: {
        usage?: CompletionPayload['usage'];
        choices?: Array<{
          delta?: {
            content?: string | Array<{ type?: string; text?: string }> | null;
            reasoning_content?: string;
            tool_calls?: Array<{
              index?: number;
              id?: string;
              type?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
          finish_reason?: string | null;
        }>;
      };
      try { chunk = JSON.parse(data) as typeof chunk; } catch { return; }
      if (chunk.usage) usage = chunk.usage;
      const choice = chunk.choices?.[0];
      if (!choice) return;
      const delta = choice.delta;
      const deltaContent = delta?.content;
      const text = typeof deltaContent === 'string'
        ? deltaContent
        : Array.isArray(deltaContent)
          ? deltaContent.filter((part) => part.type === 'text' && typeof part.text === 'string')
            .map((part) => part.text as string).join('')
          : '';
      if (text) {
        content += text;
        try { onText(text); } catch { /* UI 回调不能影响模型响应 */ }
      }
      if (delta?.reasoning_content) reasoningContent += delta.reasoning_content;
      for (const part of delta?.tool_calls ?? []) {
        const index = part.index ?? toolCalls.size;
        const current = toolCalls.get(index) ?? { function: { name: '', arguments: '' } };
        if (part.id) current.id = part.id;
        if (part.type) current.type = part.type;
        if (part.function?.name) current.function.name += part.function.name;
        if (part.function?.arguments) current.function.arguments += part.function.arguments;
        toolCalls.set(index, current);
        if (current.function.name && current.function.arguments) {
          try { onToolCallProgress?.(current.function.name, current.function.arguments); } catch { /* 纯展示回调不能影响模型响应 */ }
        }
      }
      if (choice.finish_reason) finishReason = choice.finish_reason;
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop() ?? '';
        for (const event of events) consumeEvent(event);
        if (done) break;
      }
      if (buffer.trim()) consumeEvent(buffer);
    } finally {
      reader.releaseLock();
    }

    const calls = [...toolCalls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, call]) => call)
      .filter((call): call is typeof call & { id: string } =>
        typeof call.id === 'string' && call.id.length > 0 && call.function.name.length > 0)
      .map((call) => ({
        id: call.id,
        type: call.type ?? 'function',
        function: call.function,
      }));
    return {
      ...(usage ? { usage } : {}),
      choices: [{
        message: {
          content,
          ...(reasoningContent ? { reasoning_content: reasoningContent } : {}),
          ...(calls.length ? { tool_calls: calls } : {}),
        },
        ...(finishReason ? { finish_reason: finishReason } : {}),
      }],
    };
  }

  /**
   * @param withJsonMode 是否带 response_format。部分 OpenAI 兼容端点（Ollama、
   *   某些代理）不认这个字段会直接 400，此时自动去掉该字段重试一次；
   *   JSON 仍靠 system prompt 约束 + 上层容错解析保证。
   * @param withNoThinking 是否带 reasoning_effort: 'none'。部分端点不认这个字段
   *   会 400，同样自动去掉重试一次（此时退回模型默认行为）。
   * @param tools 带值时启用 tool-calling，同时强制不启用 jsonMode。
   */
  private async request(
    messages: ChatMessage[],
    withJsonMode: boolean,
    withNoThinking: boolean,
    tools?: ToolDefinition[],
    onText?: (delta: string) => void,
    onToolCallProgress?: (name: string, argumentsSoFar: string) => void,
    signal?: AbortSignal,
  ): Promise<RawCompletion> {
    const controller = new AbortController();
    const abortFromCaller = (): void => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener('abort', abortFromCaller, { once: true });
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const body: Record<string, unknown> = {
        model: this.model,
        messages,
        temperature: 0.1,
        stream: Boolean(onText || onToolCallProgress),
        max_tokens: this.maxTokens,
      };
      if (tools) {
        body['tools'] = tools;
        body['tool_choice'] = 'auto';
        // KV handoff 长任务必须逐块取得回执，不能让模型在一个响应里并发发出
        // 多个 kv_write；否则宿主只能在整批 tool_calls 返回后才开始展示进度。
        if (tools.some((tool) => ['kv_write', 'output_append'].includes(tool.function.name))) {
          body['parallel_tool_calls'] = false;
        }
      } else if (withJsonMode) {
        body['response_format'] = { type: 'json_object' };
      }
      // 推理模型默认关思考：实测腾讯 lkeap 只认 'none'（reasoning_tokens=0），
      // 'minimal'/'low' 反而会烧满预算导致 content 为空
      if (withNoThinking) body['reasoning_effort'] = 'none';

      const requestUrl = this.proxyUrl
        ? buildProxyRequestUrl(this.endpoint, this.proxyUrl)
        : wrapWithRemoteProxy(this.endpoint);
      const response = await fetch(requestUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(onText || onToolCallProgress ? { Accept: 'text/event-stream' } : {}),
          Authorization: `Bearer ${this.apiKey}`,
          // Android 本地代理据此调整本次上游读取超时；代理端会强制限制在 300 秒。
          ...(requestUrl.includes('/?url=')
            ? { 'X-Proxy-Timeout-Ms': String(Math.min(this.timeoutMs, 300_000)) }
            : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        const badRequest = response.status === 400 || response.status === 422;
        // 端点不认 reasoning_effort → 去掉重试一次（优先于 json mode 降级）
        if (badRequest && withNoThinking && /reasoning_effort|thinking|effort/i.test(detail)) {
          clearTimeout(timer);
          return this.request(messages, withJsonMode, false, tools, onText, onToolCallProgress, signal);
        }
        // 400/422 且带了 json mode → 大概率是该字段不被支持，去掉重试一次
        if (badRequest && withJsonMode && !tools) {
          clearTimeout(timer);
          return this.request(messages, false, withNoThinking, tools, onText, undefined, signal);
        }
        const brief = detail.slice(0, 160).replace(/\s+/g, ' ');
        throw new Error(`LLM 请求失败 (HTTP ${response.status})${brief ? `：${brief}` : ''}`);
      }

      const data: CompletionPayload = onText || onToolCallProgress
        ? await this.readStreamingResponse(response, onText ?? (() => {}), onToolCallProgress)
        : await response.json() as CompletionPayload;
      const choice = data.choices?.[0];
      const message = choice?.message;
      const content = Array.isArray(message?.content)
        ? message.content
            .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
            .map((p) => p.text)
            .join('')
        : (typeof message?.content === 'string' ? message.content : '');
      const truncated = choice?.finish_reason === 'length';

      // 规范化 tool_calls：缺 id / 非法 function 的条目直接丢弃，避免 loop 里
      // 拿着坏 id 回填 role:'tool' 被端点拒绝。
      const toolCalls: ToolCall[] | undefined = message?.tool_calls
        ?.filter((c) => typeof c.id === 'string' && c.id.length > 0
          && typeof c.function?.name === 'string' && c.function.name.length > 0)
        .map((c) => ({
          id: c.id!,
          type: 'function' as const,
          function: {
            name: c.function!.name!,
            arguments: typeof c.function!.arguments === 'string' ? c.function!.arguments : '',
          },
        }));

      const result: RawCompletion = {
        content,
        ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
        ...(message?.reasoning_content ? { reasoningContent: message.reasoning_content } : {}),
        truncated,
      };

      // token 用量埋点：唯一发射点，放在「确认本次请求将成功返回」的最后一刻。
      // 超时 / 网络错误 / 非 2xx / response.json() 抛错 / 上面任何投影逻辑抛错，
      // 都会经 catch 冒泡、绝不会走到这里 —— 失败请求一律不记（2026-11-25 修正，
      // 回应「超时后统计疑似多算」）。400 降级是递归 return this.request(...)，
      // 只会记最终成功那次；chat() 对空内容抛错发生在 request() 已返回之后，
      // 那次请求确实消耗了 token，仍记一条。
      // provider 取构造时解析的原始 host，不取 wrapWithRemoteProxy 后的代理地址。
      // 数值一律 normalizeTokenValue：token 计数按定义是非负整数，端点给负数 /
      // NaN / 字符串 / Infinity 一律记 0（拒绝非法值，不是估算、不是补齐），
      // 避免脏值把「总消耗」与「按用途分项」搅乱。
      const usage = data.usage;
      const promptTokens = normalizeTokenValue(usage?.prompt_tokens);
      const completionTokens = normalizeTokenValue(usage?.completion_tokens);
      const rawTotal = usage?.total_tokens;
      const hasValidTotal = typeof rawTotal === 'number' && Number.isFinite(rawTotal) && rawTotal >= 0;
      const totalTokens = hasValidTotal ? Math.round(rawTotal) : promptTokens + completionTokens;
      const reported = usage !== undefined && (
        typeof usage.prompt_tokens === 'number'
        || typeof usage.completion_tokens === 'number'
        || typeof usage.total_tokens === 'number'
      );
      emitTokenUsage({
        ts: Date.now(),
        provider: this.provider,
        endpoint: this.endpoint,
        model: this.model,
        task: this.task,
        promptTokens,
        completionTokens,
        totalTokens,
        reported,
      });

      return result;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        if (signal?.aborted) throw error; // 用户主动结束，不伪装成超时
        throw new Error(
          `LLM 请求超时（${this.timeoutMs / 1000}s）。推理模型闲聊较慢，` +
          `可用 /llm timeout <秒> 调大，或 /llm model 换非推理模型`,
        );
      }
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abortFromCaller);
    }
  }
}
