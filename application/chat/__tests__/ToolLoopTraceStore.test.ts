import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appendLLMTrace, beginLLMTrace, clearLatestLLMTrace, finishLLMTrace, getLatestLLMTrace,
  sanitizeTraceValue, serializeLatestLLMTrace, getLLMTrace, recordLLMTraceHelpModule,
} from '../ToolLoopTraceStore';

const values = new Map<string, string>();
const storageMock = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, value); },
  removeItem: (key: string) => { values.delete(key); },
  clear: () => values.clear(),
  key: (index: number) => [...values.keys()][index] ?? null,
  get length() { return values.size; },
};

describe('ToolLoopTraceStore', () => {
  beforeEach(() => {
    values.clear();
    vi.stubGlobal('localStorage', storageMock);
    clearLatestLLMTrace();
  });

  it('records a single latest trace and exports it as JSON', () => {
    const id = beginLLMTrace({ source: 'plugin', maxTurns: 100 });
    appendLLMTrace(id, { type: 'model_response', toolCalls: [{ name: 'read_file', arguments: '{"path":"a.ts"}' }] });
    finishLLMTrace(id, { modelCalls: 1, decisions: 1 });
    const trace = getLatestLLMTrace();
    expect(trace?.events).toHaveLength(1);
    expect(JSON.parse(serializeLatestLLMTrace()!).events[0].type).toBe('model_response');
  });

  it('keeps records isolated by execution id and records help modules structurally', () => {
    const first = beginLLMTrace({ source: 'plugin' });
    appendLLMTrace(first, { type: 'model_request', messagesDelta: [{ role: 'user', content: 'first run' }] });
    const second = beginLLMTrace({ source: 'web' });
    appendLLMTrace(second, { type: 'final', reply: 'second run' });

    recordLLMTraceHelpModule(first, 'github');
    finishLLMTrace(first, { reply: 'first complete' });

    expect(getLLMTrace(first)?.helpModules).toEqual(['github']);
    expect(getLLMTrace(first)?.summary?.reply).toBe('first complete');
    expect(getLLMTrace(second)?.helpModules).toEqual([]);
    expect(getLatestLLMTrace()?.id).toBe(second);
  });

  it('redacts credentials and omits image/PDF base64 payloads', () => {
    const value = sanitizeTraceValue({
      authorization: 'Bearer secret-token',
      text: 'Authorization: Bearer abc123 and sk-abcdefghijklmnopqrstuvwxyz',
      attachment: { type: 'file', uri: 'data:application/pdf;base64,QUJDREVGRw==', label: 'match.pdf', mimeType: 'application/pdf' },
    }) as Record<string, unknown>;
    expect(value.authorization).toBe('[REDACTED]');
    expect(value.text).not.toContain('abc123');
    expect(value.text).not.toContain('sk-abcdefghijklmnopqrstuvwxyz');
    expect(JSON.stringify(value)).not.toContain('QUJDREVGRw==');
    expect(JSON.stringify(value)).toContain('match.pdf');
  });

  it('clear removes the latest trace', () => {
    beginLLMTrace({ source: 'web' });
    clearLatestLLMTrace();
    expect(getLatestLLMTrace()).toBeNull();
  });
});
