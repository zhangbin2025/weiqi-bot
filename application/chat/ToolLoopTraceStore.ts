/** 本地保留最近一次 Agent 执行的 LLM 追踪，供 /llm trace 导出排查。 */
const LATEST_KEY = 'weiqi.llm.trace.latest.id.v1';
const RECORD_PREFIX = 'weiqi.llm.trace.record.v1.';
const MAX_BYTES = 1_500_000;
const MAX_FIELD_CHARS = 80_000;
let activeRecord: LLMTraceRecord | null = null;

export interface LLMTraceRecord {
  id: string;
  startedAt: string;
  updatedAt: string;
  metadata: Record<string, unknown>;
  events: Array<Record<string, unknown>>;
  helpModules: string[];
  summary?: Record<string, unknown>;
}

function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

function redactString(value: string): string {
  return value
    .replace(/data:(?:application|image|audio|video)\/[\w.+-]+;base64,[A-Za-z0-9+/=]+/gi, '[附件 Base64 已省略]')
    .replace(/(authorization\s*[:=]\s*bearer\s+)[^\s"']+/gi, '$1[REDACTED]')
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password)\s*["']?\s*[:=]\s*["']?)[^\s,"'}]+/gi, '$1[REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{12,})\b/g, '[API_KEY_REDACTED]')
    .slice(0, MAX_FIELD_CHARS);
}

export function sanitizeTraceValue(value: unknown): unknown {
  if (typeof value === 'string') return redactString(value);
  if (Array.isArray(value)) return value.map(sanitizeTraceValue);
  if (value && typeof value === 'object') {
    const item = value as Record<string, unknown>;
    if ((item['type'] === 'image' || item['type'] === 'file') && typeof item['uri'] === 'string') {
      return { type: item['type'], label: item['label'], mimeType: item['mimeType'], bytes: item['uri'].length, content: '[附件内容未记录]' };
    }
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(item)) {
      if (/api.?key|authorization|access.?token|refresh.?token|password|secret/i.test(key)) out[key] = '[REDACTED]';
      else out[key] = sanitizeTraceValue(child);
    }
    return out;
  }
  return value;
}

function read(id?: string): LLMTraceRecord | null {
  const s = storage();
  if (!s) return null;
  try {
    const key = id ? RECORD_PREFIX + id : s.getItem(LATEST_KEY);
    if (!key) return null;
    const raw = id ? s.getItem(key) : s.getItem(RECORD_PREFIX + key);
    return raw ? JSON.parse(raw) as LLMTraceRecord : null;
  } catch { return null; }
}

function write(record: LLMTraceRecord): void {
  const s = storage();
  if (!s) return;
  try {
    let serialized = JSON.stringify(record);
    while (serialized.length > MAX_BYTES && record.events.length > 3) {
      record.events.splice(0, Math.ceil(record.events.length * 0.15));
      record.metadata['truncated'] = true;
      serialized = JSON.stringify(record);
    }
    s.setItem(RECORD_PREFIX + record.id, serialized);
  } catch { /* 日志失败不能影响 Agent 主流程 */ }
}

export function beginLLMTrace(metadata: Record<string, unknown>): string {
  if (!storage()) return '';
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const record: LLMTraceRecord = { id, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), metadata: sanitizeTraceValue(metadata) as Record<string, unknown>, events: [], helpModules: [] };
  activeRecord = record;
  write(record);
  try { storage()?.setItem(LATEST_KEY, id); } catch { /* Trace 持久化失败不能影响执行 */ }
  return id;
}

export function appendLLMTrace(id: string, event: Record<string, unknown>): void {
  if (!id || !storage()) return;
  const record = activeRecord?.id === id ? activeRecord : read(id);
  if (!record || record.id !== id) return;
  record.events.push({ at: new Date().toISOString(), ...sanitizeTraceValue(event) as Record<string, unknown> });
  record.updatedAt = new Date().toISOString();
  write(record);
}

export function finishLLMTrace(id: string, summary: Record<string, unknown>): void {
  if (!id || !storage()) return;
  const record = activeRecord?.id === id ? activeRecord : read(id);
  if (!record || record.id !== id) return;
  record.summary = sanitizeTraceValue(summary) as Record<string, unknown>;
  record.updatedAt = new Date().toISOString();
  write(record);
}

export function getLatestLLMTrace(): LLMTraceRecord | null { return read(); }

/** 按执行实例 ID 读取 Trace；绝不把其它执行的最新记录当成本次记录。 */
export function getLLMTrace(id: string): LLMTraceRecord | null {
  if (!id) return null;
  return activeRecord?.id === id ? activeRecord : read(id);
}

/** 宿主从成功的 help 调用中记录确定的模块身份，不交给 LLM 推断。 */
export function recordLLMTraceHelpModule(id: string, moduleId: string): void {
  if (!id || !moduleId.trim() || !storage()) return;
  const record = activeRecord?.id === id ? activeRecord : read(id);
  if (!record || record.id !== id) return;
  record.helpModules ??= [];
  if (!record.helpModules.includes(moduleId)) {
    record.helpModules.push(moduleId);
    record.updatedAt = new Date().toISOString();
    write(record);
  }
}
export function clearLatestLLMTrace(): void {
  const s = storage();
  activeRecord = null;
  try {
    const latestId = s?.getItem(LATEST_KEY);
    if (latestId) s?.removeItem(RECORD_PREFIX + latestId);
    s?.removeItem(LATEST_KEY);
  } catch { /* ignore */ }
}
export function serializeLatestLLMTrace(): string | null {
  const record = read();
  return record ? JSON.stringify(record, null, 2) : null;
}
