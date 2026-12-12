import { describe, expect, it } from 'vitest';
import { EntityValueFormatter } from '../EntityValueFormatter';

describe('EntityValueFormatter', () => {
  const formatter = new EntityValueFormatter();

  it('非字符串值直接转成字符串', () => {
    expect(formatter.format('count', 12)).toBe('12');
    expect(formatter.format('enabled', false)).toBe('false');
    expect(formatter.format('empty', null)).toBe('null');
  });

  it('普通短文本保持原样，长文本截断到 30 个字符', () => {
    expect(formatter.format('name', '柯洁')).toBe('柯洁');
    expect(formatter.format('sgf', 'abcdefghijklmnopqrstuvwxyz1234567890'))
      .toBe('abcdefghijklmnopqrstuvwxyz1234...');
  });

  it('普通 HTTP URL 显示为新窗口链接，并缩短展示文本', () => {
    expect(formatter.format('url', 'https://example.com/a'))
      .toBe('<a href="https://example.com/a" target="_blank" style="color: #667eea; text-decoration: none;">example.com/a</a>');
  });

  it('长 URL 路径截断展示，但链接目标保留完整 URL', () => {
    expect(formatter.format('url', 'https://example.com/abcdefghijklmnopqrstuvwx'))
      .toBe('<a href="https://example.com/abcdefghijklmnopqrstuvwx" target="_blank" style="color: #667eea; text-decoration: none;">example.com/abcdefghijklmno...</a>');
  });

  it('内置 lib:// 与 katago:// 协议只作文字展示，不生成外链', () => {
    const lib = formatter.format('url', 'lib://life-and-death/abcdef0123456789abcdef0123456789');
    const katago = formatter.format('url', 'katago://date/2026-11-12');

    expect(lib).toContain('<span style="color: #667eea;">');
    expect(lib).not.toContain('<a ');
    expect(katago).toContain('<span style="color: #667eea;">');
    expect(katago).not.toContain('<a ');
  });
});
