import type { PdfGroup } from './PdfEventTypes';

export type DraftPlayerSide = 'p1' | 'p2';

export type DraftPlayerRenameResult =
  | { ok: true; group: PdfGroup; oldName: string; newName: string }
  | { ok: false; reason: 'empty-name' | 'round-not-editable' | 'match-not-found' | 'player-not-found' | 'duplicate-name' };

/**
 * Create an immutable group copy with one draft player's name corrected.
 * All occurrences of the same player ID and that player's per-round score
 * snapshots are updated together. The source group is never mutated.
 */
export function renameDraftPlayer(
  group: PdfGroup,
  roundNumber: number,
  table: number,
  side: DraftPlayerSide,
  requestedName: string,
): DraftPlayerRenameResult {
  const newName = requestedName.trim();
  if (!newName) return { ok: false, reason: 'empty-name' };

  const targetRound = group.rounds.find((round) => round.round === roundNumber);
  if (!targetRound || targetRound.source !== 'draft') {
    return { ok: false, reason: 'round-not-editable' };
  }

  const targetMatch = targetRound.matches.find((match) => match.table === table);
  if (!targetMatch) return { ok: false, reason: 'match-not-found' };

  const playerId = side === 'p1' ? targetMatch.p1Id : targetMatch.p2Id;
  const oldName = side === 'p1' ? targetMatch.p1Name : targetMatch.p2Name;
  if (!playerId || !oldName) return { ok: false, reason: 'player-not-found' };
  if (oldName === newName) {
    return { ok: true, group, oldName, newName };
  }

  // A different ID already using the requested name would be merged by ranking.
  for (const round of group.rounds) {
    for (const match of round.matches) {
      if (match.p1Name === newName && match.p1Id !== playerId) {
        return { ok: false, reason: 'duplicate-name' };
      }
      if (match.p2Name === newName && match.p2Id !== playerId) {
        return { ok: false, reason: 'duplicate-name' };
      }
      if (Object.prototype.hasOwnProperty.call(round.pdfScores, newName)
        && Object.prototype.hasOwnProperty.call(round.pdfScores, oldName)) {
        return { ok: false, reason: 'duplicate-name' };
      }
    }
  }

  const updatedGroup: PdfGroup = {
    ...group,
    rounds: group.rounds.map((round) => ({
      ...round,
      matches: round.matches.map((match) => ({
        ...match,
        ...(match.p1Id === playerId ? { p1Name: newName } : {}),
        ...(match.p2Id === playerId ? { p2Name: newName } : {}),
      })),
      pdfScores: (() => {
        if (!Object.prototype.hasOwnProperty.call(round.pdfScores, oldName)) {
          return { ...round.pdfScores };
        }
        const scores = { ...round.pdfScores, [newName]: round.pdfScores[oldName]! };
        delete scores[oldName];
        return scores;
      })(),
    })),
  };

  return { ok: true, group: updatedGroup, oldName, newName };
}
