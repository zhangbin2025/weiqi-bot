import type { IModelGateway } from '../model/IModelGateway';
import { getPromptText } from '../prompt/PromptManager';
import type { LLMTraceRecord } from './ToolLoopTraceStore';

const MAX_TRACE_CHARS = 48_000;

function clip(value: unknown, limit: number): string {
  if (typeof value === 'string') return value.slice(0, limit);
  if (value === undefined || value === null) return '';
  try { return JSON.stringify(value).slice(0, limit); }
  catch { return String(value).slice(0, limit); }
}

/** 只把本次执行的用户请求、真实工具结果和最终答复交给 LLM。 */
export function compactExecutionTrace(trace: LLMTraceRecord): string {
  const events: Array<Record<string, unknown>> = trace.events.flatMap((event): Array<Record<string, unknown>> => {
    const type = event['type'];
    if (type === 'model_request') {
      const messages = Array.isArray(event['messagesDelta'])
        ? event['messagesDelta']
            .filter((message): message is Record<string, unknown> =>
              Boolean(message && typeof message === 'object' && message['role'] === 'user'))
            .slice(-8)
            .map((message) => ({ content: clip(message['content'], 3_000) }))
        : [];
      return messages.length ? [{ type, messages }] : [];
    }
    if (type === 'tool_result') {
      return [{
        type,
        tool: clip(event['tool'], 120),
        ok: event['ok'] === true,
        detail: clip(event['detail'], 800),
        observation: clip(event['observation'], 4_000),
      }];
    }
    if (type === 'final') return [{ type, reply: clip(event['reply'], 2_500) }];
    return [];
  });
  const firstRequest = events.find((event) => 'messages' in event);
  let recent = events.filter((event) => !('messages' in event)).slice(-24);
  let payload = {
    source: trace.metadata['source'] ?? 'unknown',
    helpModules: [...new Set(trace.helpModules ?? [])],
    traceTruncated: trace.metadata['truncated'] === true,
    events: [...(firstRequest ? [firstRequest] : []), ...recent],
    evidenceReduced: events.length > (firstRequest ? 1 : 0) + recent.length,
  };
  let serialized = JSON.stringify(payload);
  while (serialized.length > MAX_TRACE_CHARS && recent.length > 1) {
    recent = recent.slice(Math.ceil(recent.length / 2));
    payload = { ...payload, events: [...(firstRequest ? [firstRequest] : []), ...recent], evidenceReduced: true };
    serialized = JSON.stringify(payload);
  }
  return serialized;
}

function parseModelJson(text: string): unknown {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(cleaned) as unknown; } catch { /* extract JSON object */ }
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1)) as unknown;
  throw new Error('模型没有返回有效的项目知识 JSON');
}

/** 使用指定执行实例的 Trace 提炼项目知识；不读取聊天历史，也不访问全局 latest。 */
export async function distillTraceProjectKnowledge(
  gateway: IModelGateway,
  trace: LLMTraceRecord,
): Promise<{ title: string; summary: string; content: string } | undefined> {
  if (!trace.events.length) throw new Error('本次执行没有可供沉淀的 Trace 事件');
  if (!gateway.isReady()) throw new Error('LLM 尚未就绪，无法总结项目知识');
  const response = await gateway.execute({
    task: 'chat.reply',
    messages: [
      { role: 'system', content: getPromptText('chat.trace-knowledge.distill.system') },
      { role: 'user', content: compactExecutionTrace(trace) },
    ],
    options: { jsonMode: true, maxTokens: 1800, timeoutMs: 45_000 },
  });
  const parsed = parseModelJson(response.text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('模型返回的项目知识格式不正确');
  }
  const value = parsed as Record<string, unknown>;
  if (typeof value['content'] !== 'string' || !value['content'].trim()) return undefined;
  return {
    title: typeof value['title'] === 'string' && value['title'].trim() ? value['title'].trim().slice(0, 100) : '项目知识',
    summary: typeof value['summary'] === 'string' ? value['summary'].trim().slice(0, 300) : '',
    content: value['content'].trim().slice(0, 12_000),
  };
}
