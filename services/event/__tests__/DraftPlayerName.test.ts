import { describe, expect, it } from 'vitest';
import type { PdfGroup } from '../PdfEventTypes';
import type { Match } from '../types';
import { renameDraftPlayer } from '../DraftPlayerName';
import { recalcWinLoss } from '../WinLoss';

const match = (
  bout: number, table: number,
  p1Id: number, p1Name: string,
  p2Id: number, p2Name: string,
): Match => ({
  bout, table, p1Id, p1Name, p1Score: 0, p2Id, p2Name, p2Score: 0,
});

function makeGroup(): PdfGroup {
  return {
    id: 'group-1',
    name: '公开组',
    rounds: [
      {
        round: 1,
        source: 'draft',
        importedAt: 1,
        matches: [match(1, 1, 11, '张三', 12, '李四')],
        pdfScores: { 张三: 2, 李四: 0 },
      },
      {
        round: 2,
        source: 'draft',
        importedAt: 2,
        matches: [match(2, 1, 13, '王五', 11, '张三')],
        pdfScores: { 张三: 4, 王五: 2 },
      },
    ],
  };
}

describe('renameDraftPlayer', () => {
  it('updates the selected player in both colors across rounds and migrates score keys', () => {
    const original = makeGroup();
    const result = renameDraftPlayer(original, 1, 1, 'p1', '  张三丰  ');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.oldName).toBe('张三');
    expect(result.newName).toBe('张三丰');
    expect(result.group.rounds[0]!.matches[0]!.p1Name).toBe('张三丰');
    expect(result.group.rounds[1]!.matches[0]!.p2Name).toBe('张三丰');
    expect(result.group.rounds[0]!.pdfScores).toEqual({ 张三丰: 2, 李四: 0 });
    expect(result.group.rounds[1]!.pdfScores).toEqual({ 张三丰: 4, 王五: 2 });
    expect(original.rounds[0]!.matches[0]!.p1Name).toBe('张三');
    expect(original.rounds[1]!.matches[0]!.p2Name).toBe('张三');
  });

  it('recalculates round win/loss scores after a corrected name is applied', () => {
    const result = renameDraftPlayer(makeGroup(), 1, 1, 'p1', '张三丰');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    recalcWinLoss(result.group);

    expect(result.group.rounds[0]!.matches[0]!.p1Score).toBe(2);
    expect(result.group.rounds[0]!.matches[0]!.p2Score).toBe(0);
  });

  it('does not create ghost bye matches when OCR variants remain in other rounds', () => {
    const group = makeGroup();
    group.rounds.push({
      round: 3,
      source: 'draft',
      importedAt: 3,
      matches: [match(3, 1, 16, '张三丰', 17, '赵六')],
      pdfScores: { 张三丰: 6, 赵六: 2 },
    });
    // 第 2 轮仍然保留 OCR 变体名；它与第 1/3 轮的真实棋手 ID 不同。
    group.rounds[1]!.matches[0]!.p2Id = 18;
    group.rounds[1]!.matches[0]!.p2Name = '张叁';
    group.rounds[1]!.pdfScores = { 张叁: 4, 王五: 2 };
    group.rounds[0]!.matches[0]!.p1Score = 1;
    const matchCounts = group.rounds.map((round) => round.matches.length);

    const result = renameDraftPlayer(group, 1, 1, 'p1', '张三丰');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    recalcWinLoss(result.group, {
      addByeMatches: false,
      preserveScoresWhenSnapshotMissing: true,
    });

    expect(result.group.rounds.map((round) => round.matches.length)).toEqual(matchCounts);
    expect(result.group.rounds.flatMap((round) => round.matches).some((item) => item.p1Id === -1)).toBe(false);
    expect(result.group.rounds[1]!.matches[0]!.p2Name).toBe('张叁');
    expect(result.group.rounds[1]!.pdfScores).toEqual({ 张叁: 4, 王五: 2 });
    // OCR 变体属于独立临时 ID，快照无法安全归属；改名回算必须保留原分且不造轮空。
    expect(result.group.rounds[0]!.matches[0]!.p1Score).toBe(1);
    expect(result.group.rounds[1]!.matches[0]!.p2Score).toBe(0);
  });

  it('updates a white player without changing the opponent', () => {
    const result = renameDraftPlayer(makeGroup(), 1, 1, 'p2', '李四新');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.group.rounds[0]!.matches[0]!.p2Name).toBe('李四新');
    expect(result.group.rounds[0]!.matches[0]!.p1Name).toBe('张三');
  });

  it('rejects empty names and keeps the original data untouched', () => {
    const original = makeGroup();
    const result = renameDraftPlayer(original, 1, 1, 'p1', '  ');
    expect(result).toEqual({ ok: false, reason: 'empty-name' });
    expect(original.rounds[0]!.matches[0]!.p1Name).toBe('张三');
  });

  it('rejects editing a PDF-imported round', () => {
    const group = makeGroup();
    group.rounds[0]!.source = 'pdf';
    expect(renameDraftPlayer(group, 1, 1, 'p1', '新名字')).toEqual({
      ok: false, reason: 'round-not-editable',
    });
  });

  it('treats legacy rounds without a source marker as read-only', () => {
    const group = makeGroup();
    delete group.rounds[0]!.source;
    expect(renameDraftPlayer(group, 1, 1, 'p1', '新名字')).toEqual({
      ok: false, reason: 'round-not-editable',
    });
  });

  it('merges a corrected OCR variant into the existing player identity', () => {
    const group = makeGroup();
    group.rounds[0]!.matches.push(match(1, 2, 14, '张三丰', 15, '赵六'));
    group.rounds[0]!.pdfScores['张三丰'] = 3;

    const result = renameDraftPlayer(group, 1, 1, 'p1', '张三丰');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const [first, second] = result.group.rounds[0]!.matches;
    expect(first!.p1Name).toBe('张三丰');
    expect(second!.p1Name).toBe('张三丰');
    expect(first!.p1Id).toBe(second!.p1Id);
    // When both keys existed in one snapshot, retain the canonical-name value.
    expect(result.group.rounds[0]!.pdfScores).toMatchObject({ 张三丰: 3 });
    expect(result.group.rounds[0]!.pdfScores).not.toHaveProperty('张三');
    expect(result.group.rounds[1]!.pdfScores).toMatchObject({ 张三丰: 4 });
  });

  it('rejects missing matches and empty player slots', () => {
    expect(renameDraftPlayer(makeGroup(), 1, 99, 'p1', '新名字')).toEqual({
      ok: false, reason: 'match-not-found',
    });
    const group = makeGroup();
    group.rounds[0]!.matches[0]!.p1Id = 0;
    expect(renameDraftPlayer(group, 1, 1, 'p1', '新名字')).toEqual({
      ok: false, reason: 'player-not-found',
    });
  });

  it('returns the original group for an unchanged name', () => {
    const group = makeGroup();
    const result = renameDraftPlayer(group, 1, 1, 'p1', '张三');
    expect(result).toEqual({ ok: true, group, oldName: '张三', newName: '张三' });
  });
});
