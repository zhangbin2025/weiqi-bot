import type { IModelGateway, ModelMessage } from '../model/IModelGateway';
import type { PluginTraceStep } from '@domain/plugin/types';
import type { OutputProgress, OutputService } from '../output/OutputService';
import {
  runToolLoop,
  type ToolLoopDeps,
  type ToolLoopRequest,
  type ToolLoopResult,
} from '../chat/ToolLoop';

export interface LLMJsonOutput {
  format: 'json';
  schema?: Record<string, unknown>;
  repairAttempts?: number;
}

export type LLMExecutionEvent =
  | { type: 'text.delta'; text: string }
  | { type: 'text.reset' }
  | { type: 'trace'; step: PluginTraceStep }
  | { type: 'tool.progress'; name: string }
  | { type: 'tool.result'; name: string; ok: boolean; detail: string }
  | { type: 'output.progress'; progress: OutputProgress };

export interface LLMExecutionResult extends ToolLoopResult {
  data?: unknown;
}

export interface LLMExecutionOptions {
  output?: LLMJsonOutput;
  onEvent?: (event: LLMExecutionEvent) => void;
}

function emit(handler: LLMExecutionOptions['onEvent'], event: LLMExecutionEvent): void {
  try { handler?.(event); } catch { /* presentation callbacks never interrupt execution */ }
}

function readPartialJsonStringField(json: string, field: string): string | null {
  const keyAt = json.indexOf(`"${field}"`);
  if (keyAt < 0) return null;
  let i = keyAt + field.length + 2;
  while (i < json.length && /\\s/.test(json[i]!)) i++;
  if (json[i++] !== ':') return null;
  while (i < json.length && /\\s/.test(json[i]!)) i++;
  if (json[i++] !== '"') return null;
  let value = '';
  while (i < json.length) {
    const ch = json[i++]!;
    if (ch === '"') return value;
    if (ch !== '\\\\') { value += ch; continue; }
    if (i >= json.length) break;
    const escaped = json[i++]!;
    const simple: Record<string, string> = { '"': '"', '\\\\': '\\\\', '/': '/', b: '\\b', f: '\\f', n: '\\n', r: '\\r', t: '\\t' };
    if (escaped in simple) value += simple[escaped]!;
    else if (escaped === 'u') {
      const hex = json.slice(i, i + 4);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) break;
      value += String.fromCharCode(parseInt(hex, 16));
      i += 4;
    } else break;
  }
  return null;
}

export function parseJsonOutput(text: string): unknown {
  const trimmed = text.trim();
  const candidates = [trimmed.replace(/^\`\`\`(?:json)?\\s*/i, '').replace(/\\s*\`\`\`$/, '')];
  const start = trimmed.search(/[\\[{]/);
  if (start >= 0) candidates.push(trimmed.slice(start));
  for (const candidate of candidates) {
    try { return JSON.parse(candidate) as unknown; } catch { /* try balanced extraction */ }
    const opening = candidate.search(/[\\[{]/);
    if (opening < 0) continue;
    const open = candidate[opening]!;
    const close = open === '{' ? '}' : ']';
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (let i = opening; i < candidate.length; i++) {
      const ch = candidate[i]!;
      if (quoted) {
        if (escaped) escaped = false;
        else if (ch === '\\\\') escaped = true;
        else if (ch === '"') quoted = false;
        continue;
      }
      if (ch === '"') quoted = true;
      else if (ch === open) depth++;
      else if (ch === close && --depth === 0) {
        try { return JSON.parse(candidate.slice(opening, i + 1)) as unknown; } catch { break; }
      }
    }
  }
  throw new Error('模型返回的内容不是有效 JSON');
}

export function validateJsonSchema(value: unknown, schema: Record<string, unknown>, path = '$'): string | null {
  const type = schema['type'];
  const actual = value === null ? 'null'
    : Array.isArray(value) ? 'array'
      : typeof value === 'number' && Number.isInteger(value) ? 'integer'
        : typeof value;
  if (typeof type === 'string') {
    const allowed = type === 'number' ? ['number', 'integer'] : [type];
    if (!allowed.includes(actual)) return `${path} 应为 ${type}，实际为 ${actual}`;
  }
  const enumValues = schema['enum'];
  if (Array.isArray(enumValues) && !enumValues.some((item) => JSON.stringify(item) === JSON.stringify(value))) {
    return `${path} 不在允许的 enum 范围内`;
  }
  if (Array.isArray(value)) {
    const items = schema['items'];
    if (items && typeof items === 'object' && !Array.isArray(items)) {
      for (let i = 0; i < value.length; i++) {
        const error = validateJsonSchema(value[i], items as Record<string, unknown>, `${path}[${i}]`);
        if (error) return error;
      }
    }
    if (typeof schema['minItems'] === 'number' && value.length < schema['minItems']) return `${path} 数组项目不足`;
    if (typeof schema['maxItems'] === 'number' && value.length > schema['maxItems']) return `${path} 数组项目过多`;
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const object = value as Record<string, unknown>;
    const required = Array.isArray(schema['required']) ? schema['required'] : [];
    for (const key of required) if (typeof key === 'string' && !(key in object)) return `${path} 缺少必填字段 ${key}`;
    const properties = schema['properties'] && typeof schema['properties'] === 'object'
      ? schema['properties'] as Record<string, unknown> : {};
    for (const [key, item] of Object.entries(object)) {
      const childSchema = properties[key];
      if (childSchema && typeof childSchema === 'object' && !Array.isArray(childSchema)) {
        const error = validateJsonSchema(item, childSchema as Record<string, unknown>, `${path}.${key}`);
        if (error) return error;
      } else if (schema['additionalProperties'] === false) return `${path} 不允许字段 ${key}`;
    }
  }
  return null;
}

export class LLMExecutionRuntime {
  constructor(
    private readonly gateway: IModelGateway,
    private readonly outputService?: OutputService,
  ) {}

  async execute(
    deps: Omit<ToolLoopDeps, 'gateway'>,
    request: ToolLoopRequest,
    options: LLMExecutionOptions = {},
  ): Promise<LLMExecutionResult> {
    let latestOutput: OutputProgress | undefined;
    const hasOutputListener = typeof this.outputService?.setProgressListener === 'function';
    if (hasOutputListener) {
      this.outputService!.setProgressListener((progress) => {
        latestOutput = progress;
        emit(options.onEvent, { type: 'output.progress', progress });
      });
    }
    const loopRequest: ToolLoopRequest = {
      ...request,
      ...(request.onText || options.onEvent ? {
        onText: (delta) => {
          request.onText?.(delta);
          emit(options.onEvent, { type: 'text.delta', text: delta });
        },
      } : {}),
      ...(request.onTextReset || options.onEvent ? {
        onTextReset: () => {
          request.onTextReset?.();
          emit(options.onEvent, { type: 'text.reset' });
        },
      } : {}),
      ...(request.onTrace || options.onEvent ? {
        onTrace: (step) => {
          request.onTrace?.(step);
          emit(options.onEvent, { type: 'trace', step });
        },
      } : {}),
      ...(request.onToolCallProgress || options.onEvent ? {
        onToolCallProgress: (name, argumentsSoFar) => {
          request.onToolCallProgress?.(name, argumentsSoFar);
          emit(options.onEvent, { type: 'tool.progress', name });
          if (name === 'output_append' && latestOutput?.status === 'writing') {
            const content = readPartialJsonStringField(argumentsSoFar, 'content');
            const taskId = readPartialJsonStringField(argumentsSoFar, 'taskId');
            if (content !== null && taskId === latestOutput.taskId) {
              const progress = {
                ...latestOutput,
                characters: latestOutput.characters + Array.from(content).length,
              };
              emit(options.onEvent, { type: 'output.progress', progress });
            }
          }
        },
      } : {}),
      ...(request.onToolResult || options.onEvent ? {
        onToolResult: async (name, args, outcome) => {
          await request.onToolResult?.(name, args, outcome);
          emit(options.onEvent, { type: 'tool.result', name, ok: outcome.ok, detail: outcome.detail });
        },
      } : {}),
    };
    try {
      const result = await runToolLoop({ ...deps, gateway: this.gateway }, loopRequest);
      if (options.output?.format !== 'json') return result;
      const data = await this.ensureJson(result.reply, request.messages, options.output, request.signal);
      return { ...result, data };
    } finally {
      if (hasOutputListener) this.outputService!.setProgressListener(undefined);
    }
  }

  private async ensureJson(
    reply: string,
    originalMessages: ModelMessage[],
    output: LLMJsonOutput,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const schemaText = output.schema ? JSON.stringify(output.schema) : '未指定 Schema；保留模型生成的业务字段。';
    let candidate = reply;
    const attempts = Math.max(0, Math.min(2, output.repairAttempts ?? 2));
    let lastError = '';
    for (let attempt = 0; attempt <= attempts; attempt++) {
      try {
        const parsed = parseJsonOutput(candidate);
        const validation = output.schema ? validateJsonSchema(parsed, output.schema) : null;
        if (validation) throw new Error(validation);
        return parsed;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        if (attempt === attempts) break;
        const repaired = await this.gateway.execute({
          task: 'chat.reply',
          messages: [
            { role: 'system', content: '你是 JSON 数据修复器。只输出一个严格合法的 JSON 对象或数组，不要 Markdown、代码围栏或解释。不得凭空编造、删除或概括原始数据；只修复格式并满足给定 Schema。' },
            { role: 'user', content: JSON.stringify({
              schema: output.schema ?? null,
              validationError: lastError,
              originalResponse: candidate,
              instruction: `请修复上面的 JSON。Schema：${schemaText}`,
            }) },
          ],
          options: { jsonMode: true, maxTokens: 8192, timeoutMs: 120_000 },
          ...(signal ? { signal } : {}),
        });
        candidate = repaired.text;
      }
    }
    throw new Error(`模型返回的 JSON 无法解析或未通过结构校验：${lastError}。请缩小本次数据量后重试。`);
  }
}
