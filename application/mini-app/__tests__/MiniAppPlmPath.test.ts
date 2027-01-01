import { describe, expect, it } from 'vitest';
import { isPlmIndexWriteAlreadyApplied, parsePlmProblemPath } from '../MiniAppPlmPath';

describe('parsePlmProblemPath', () => {
  const id = 'plm-wqbot-0123456789abcdef0123456789abcdef';

  it.each([
    [`problems/${id}/v1.json`, `problems/${id}/v1.json`],
    [` /problems/${id}/v1.json `, `problems/${id}/v1.json`],
    [`./problems//${id}//v2.json`, `problems/${id}/v2.json`],
    [`problems%2F${id}%2Fv3.json`, `problems/${id}/v3.json`],
    [`problems\\\\${id}\\\\v4.json`, `problems/${id}/v4.json`],
  ])('normalizes %s', (input, expected) => {
    expect(parsePlmProblemPath(input)?.path).toBe(expected);
  });

  it.each([
    undefined,
    null,
    '',
    'problems/../v1.json',
    'problems/a/b/v1.json',
    'problems/a/v0.json',
    'problems/a/v1.json/extra',
    'other/a/v1.json',
    'https://example.com/problems/a/v1.json',
    'problems/%E0%A4%A/v1.json',
  ])('rejects unsafe path %s', (input) => {
    expect(parsePlmProblemPath(input)).toBeNull();
  });

  it('returns the exact ID and numeric revision used by the write guard', () => {
    expect(parsePlmProblemPath(`problems/${id}/v12.json`)).toEqual({
      path: `problems/${id}/v12.json`,
      problemId: id,
      revision: 12,
    });
  });

  it('accepts a legacy index write only when the host already appended the same entries', () => {
    const incoming = JSON.stringify({ problems: [{ problemId: 'plm-wqbot-a', path: 'problems/plm-wqbot-a/v1.json' }], updatedAt: 'old' });
    const current = JSON.stringify({ problems: [{ problemId: 'plm-wqbot-a', path: 'problems/plm-wqbot-a/v1.json' }], updatedAt: 'new' });
    expect(isPlmIndexWriteAlreadyApplied(incoming, current)).toBe(true);
    expect(isPlmIndexWriteAlreadyApplied(incoming, JSON.stringify({ problems: [] }))).toBe(false);
    expect(isPlmIndexWriteAlreadyApplied('{bad json', current)).toBe(false);
  });

});
