import { describe, expect, it } from 'vitest';
import { parseJsonOutput, validateJsonSchema } from '../LLMExecutionRuntime';

describe('LLMExecutionRuntime JSON output', () => {
  it('parses JSON wrapped in a Markdown fence', () => {
    expect(parseJsonOutput('```json\n{"items":[1,2]}\n```')).toEqual({ items: [1, 2] });
  });

  it('extracts a JSON object surrounded by explanatory text', () => {
    expect(parseJsonOutput('结果如下： {"ok":true} 已完成')).toEqual({ ok: true });
  });

  it('validates required fields, nested values and array item types', () => {
    const schema = {
      type: 'object',
      required: ['lessons'],
      properties: {
        lessons: {
          type: 'array',
          items: {
            type: 'object',
            required: ['title', 'questions'],
            properties: {
              title: { type: 'string' },
              questions: { type: 'array', items: { type: 'string' } },
            },
          },
        },
      },
      additionalProperties: false,
    };
    expect(validateJsonSchema({ lessons: [{ title: '气', questions: ['什么是气？'] }] }, schema as Record<string, unknown>)).toBeNull();
    expect(validateJsonSchema({ lessons: [{ title: '气', questions: [1] }] }, schema as Record<string, unknown>)).toContain('应为 string');
  });
});
