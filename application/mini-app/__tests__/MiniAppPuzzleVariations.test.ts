import { describe, expect, it } from 'vitest';
import { extractPuzzleVariations } from '../MiniAppPuzzleVariations';

describe('extractPuzzleVariations', () => {
  it('保留完整着法路径并拆开正解与失败分支', () => {
    const result = extractPuzzleVariations(
      '(;SZ[9]AB[dd];B[ee](;W[ff]C[正解图])(;W[gg]C[失败图]))',
    );
    expect(result).toEqual([
      {
        id: 'variation-0001',
        role: 'correct',
        moves: [
          { color: 'black', kind: 'play', x: 4, y: 4 },
          { color: 'white', kind: 'play', x: 5, y: 5 },
        ],
      },
      {
        id: 'variation-0002',
        role: 'incorrect',
        moves: [
          { color: 'black', kind: 'play', x: 4, y: 4 },
          { color: 'white', kind: 'play', x: 6, y: 6 },
        ],
      },
    ]);
  });

  it('识别 pass 着法', () => {
    expect(extractPuzzleVariations('(;SZ[9]AB[dd];B[];W[tt])')[0]?.moves).toEqual([
      { color: 'black', kind: 'pass' },
      { color: 'white', kind: 'pass' },
    ]);
  });

  it('拒绝解析失败或没有着法的题目', () => {
    expect(extractPuzzleVariations('not sgf')).toEqual([]);
    expect(extractPuzzleVariations('(;SZ[9]AB[dd])')).toEqual([]);
  });
});
