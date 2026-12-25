import { describe, expect, it } from 'vitest';
import { validateEventDraft } from '../EventDraft';
import { recalcWinLoss } from '../WinLoss';

describe('full tournament event draft', () => {
  it('accepts all rounds and preserves explicit wins, losses, pending games and byes', () => {
    const checked = validateEventDraft({
      title: '对阵编排测试杯',
      groupName: '公开组',
      rounds: [
        { round: 1, matches: [
          { table: 1, p1Name: '甲', p2Name: '乙', result: 'B' },
          { table: 2, p1Name: '丙', p2Name: '', result: 'BYE' },
        ] },
        { round: 2, matches: [
          { table: 1, p1Name: '甲', p2Name: '丙', result: 'W' },
          { table: 2, p1Name: '乙', p2Name: '丁', result: 'PENDING' },
        ] },
      ],
    });

    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.draft.rounds).toHaveLength(2);
    expect(checked.draft.rounds?.[0]?.explicitResults).toBe(true);
    expect(checked.draft.rounds?.[0]?.matches.map(m => [m.p1Score, m.p2Score])).toEqual([
      [2, 0], [2, 0],
    ]);
    expect(checked.draft.rounds?.[1]?.matches.map(m => [m.p1Score, m.p2Score])).toEqual([
      [0, 2], [0, 0],
    ]);
    expect(checked.draft.round).toBe(2);
  });

  it('rejects duplicate rounds and invalid bye shapes', () => {
    const checked = validateEventDraft({
      title: '测试杯',
      rounds: [
        { round: 1, matches: [{ p1Name: '甲', p2Name: '', result: 'B' }] },
        { round: 1, matches: [{ p1Name: '乙', p2Name: '', result: 'BYE' }] },
      ],
    });
    expect(checked.ok).toBe(false);
  });

  it('recalculation does not erase explicit results, including the final round', () => {
    const checked = validateEventDraft({
      title: '测试杯',
      rounds: [
        { round: 1, matches: [{ p1Name: '甲', p2Name: '乙', result: 'B' }] },
        { round: 2, matches: [{ p1Name: '乙', p2Name: '甲', result: 'W' }] },
      ],
    });
    if (!checked.ok) throw new Error(checked.errors.join('；'));
    const rounds = checked.draft.rounds!;
    recalcWinLoss({ rounds });
    expect(rounds.map(round => round.matches.map(m => [m.p1Score, m.p2Score]))).toEqual([
      [[2, 0]], [[0, 2]],
    ]);
  });
});
