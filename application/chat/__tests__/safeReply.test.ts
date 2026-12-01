import { describe, expect, it } from 'vitest';
import { safeReply, DEFAULT_REPLY_MAX_CHARS } from '../safeReply';

describe('safeReply', () => {
  it('默认只做安全清洗，不截断长文本', () => {
    const value = '围棋题目'.repeat(5000);
    expect(safeReply(value)).toBe(value);
    expect(DEFAULT_REPLY_MAX_CHARS).toBe(Number.POSITIVE_INFINITY);
  });
  it('仍然转义 HTML 并清理控制字符', () => {
    expect(safeReply('<script>&"\u0001\'')).toBe('&lt;script&gt;&amp;&quot;&#39;');
  });
  it('仅在调用方显式指定时截断', () => {
    expect(safeReply('abcdef', 3)).toBe('abc…');
  });
});
