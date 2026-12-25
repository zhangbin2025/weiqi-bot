/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PdfEventService } from '../PdfEventService';
import type { Match } from '../types';

const makeMatch = (): Match => ({
  bout: 1, table: 1,
  p1Id: 1, p1Name: '识别错误', p1Score: 0,
  p2Id: 2, p2Name: '李四', p2Score: 0,
});

describe('PdfEventService draft source and persistence', () => {
  const service = new PdfEventService();
  let nextId = 0;

  beforeAll(async () => {
    await service.init();
  });

  beforeEach(async () => {
    nextId = 0;
    vi.stubGlobal('crypto', { randomUUID: () => `test-id-${++nextId}` });
    await service.clearAll();
  });

  afterEach(async () => {
    await service.clearAll();
    vi.unstubAllGlobals();
  });

  it('replaces all rounds in the target group without leaving stale rounds or removing other groups', async () => {
    await service.importRound('整场赛事', '公开组', 1, [makeMatch()], {});
    await service.importRound('整场赛事', '女子组', 1, [makeMatch()], {});
    const makeRound = (round: number) => ({
      round,
      matches: [{ ...makeMatch(), bout: round, p1Score: 2, p2Score: 0 }],
      pdfScores: {},
      explicitResults: true as const,
    });

    const imported = await service.importRounds('整场赛事', '公开组', [
      makeRound(1), makeRound(2),
    ]);
    const publicGroup = imported.groups.find(group => group.name === '公开组')!;
    expect(publicGroup.rounds.map(round => round.round)).toEqual([1, 2]);
    expect(publicGroup.rounds.every(round => round.explicitResults)).toBe(true);
    expect(imported.groups.some(group => group.name === '女子组')).toBe(true);

    const replaced = await service.importRounds('整场赛事', '公开组', [makeRound(1)]);
    expect(replaced.groups.find(group => group.name === '公开组')?.rounds.map(round => round.round))
      .toEqual([1]);
  });

  it('keeps the existing importRound signature read-only by default', async () => {
    const event = await service.importRound('测试赛事', '公开组', 1, [makeMatch()], {});
    expect(event.groups[0]!.rounds[0]!.source).toBe('pdf');
  });

  it('persists the explicit draft source and later name corrections', async () => {
    const event = await service.importRound('图片赛事', '公开组', 1, [makeMatch()], {}, 'draft');
    const round = event.groups[0]!.rounds[0]!;
    expect(round.source).toBe('draft');

    round.matches[0]!.p1Name = '正确姓名';
    await service.saveEvent(event);

    const restored = await service.getEvent(event.id);
    expect(restored?.groups[0]!.rounds[0]!.source).toBe('draft');
    expect(restored?.groups[0]!.rounds[0]!.matches[0]!.p1Name).toBe('正确姓名');
  });
});
