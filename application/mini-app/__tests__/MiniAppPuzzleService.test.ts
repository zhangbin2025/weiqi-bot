import { describe, expect, it } from 'vitest';
import { extractInitialPuzzlePosition } from '../MiniAppPuzzleService';

describe('extractInitialPuzzlePosition', () => {
  it('只读取根节点摆子，不把第一手着法混入初始局面', () => {
    const result = extractInitialPuzzlePosition('(;SZ[19]AB[dd][pd]AW[dp];W[qq])');
    expect(result).toEqual({
      boardSize: 19,
      nextPlayer: 'black',
      stones: [
        { x: 3, y: 3, color: 'black' },
        { x: 15, y: 3, color: 'black' },
        { x: 3, y: 15, color: 'white' },
      ],
    });
  });

  it('读取首个非着法节点的摆子与明确的先手方', () => {
    const result = extractInitialPuzzlePosition('(;SZ[9];AB[aa][cc]AW[bb]PL[W])');
    expect(result).toEqual({
      boardSize: 9,
      nextPlayer: 'white',
      stones: [
        { x: 0, y: 0, color: 'black' },
        { x: 1, y: 1, color: 'white' },
        { x: 2, y: 2, color: 'black' },
      ],
    });
  });

  it('未指定 PL 与让子时，从第一手着法推断先手方', () => {
    const result = extractInitialPuzzlePosition('(;SZ[9]AB[dd];W[ee])');
    expect(result?.nextPlayer).toBe('white');
  });

  it('拒绝无法证明为初始局面的根节点着法与空棋盘', () => {
    expect(extractInitialPuzzlePosition('(;SZ[19]B[dd]AB[pp])')).toBeNull();
    expect(extractInitialPuzzlePosition('(;SZ[19];W[dd])')).toBeNull();
  });
});
