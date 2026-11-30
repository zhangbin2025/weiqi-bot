import type { PdfGroup } from './PdfEventTypes';
import { normalizePlayerIds } from './PlayerIds';

export type DraftPlayerSide = 'p1' | 'p2';

export type DraftPlayerRenameResult =
  | { ok: true; group: PdfGroup; oldName: string; newName: string }
  | { ok: false; reason: 'empty-name' | 'round-not-editable' | 'match-not-found' | 'player-not-found' };

/**
 * Create an immutable group copy with one draft player's name corrected.
 * All occurrences of the selected player ID and an existing canonical-name ID
 * are renamed. Their OCR name aliases are removed from every score snapshot,
 * retaining the canonical value when both canonical and alias keys exist.
 * normalizePlayerIds then merges the identities using the detail page's rule.
 * The source group is never mutated.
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

  // Include an already-existing canonical identity so OCR aliases attached to
  // either ID are collapsed together, not just the name on the selected row.
  const playerIds = new Set<number>([playerId]);
  for (const round of group.rounds) {
    for (const match of round.matches) {
      if (match.p1Name === newName && match.p1Id) playerIds.add(match.p1Id);
      if (match.p2Name === newName && match.p2Id) playerIds.add(match.p2Id);
    }
  }
  const aliasNames = new Set<string>([oldName, newName]);
  for (const round of group.rounds) {
    for (const match of round.matches) {
      if (playerIds.has(match.p1Id) && match.p1Name) aliasNames.add(match.p1Name);
      if (playerIds.has(match.p2Id) && match.p2Name) aliasNames.add(match.p2Name);
    }
  }

  const updatedGroup: PdfGroup = {
    ...group,
    rounds: group.rounds.map((round) => ({
      ...round,
      matches: round.matches.map((match) => ({
        ...match,
        ...(playerIds.has(match.p1Id) ? { p1Name: newName } : {}),
        ...(playerIds.has(match.p2Id) ? { p2Name: newName } : {}),
      })),
      pdfScores: (() => {
        const scores = { ...round.pdfScores };
        // Keep the canonical snapshot when present; otherwise migrate the first
        // available OCR alias value. Remove every alias to prevent phantom byes.
        if (!Object.prototype.hasOwnProperty.call(scores, newName)) {
          const sourceName = [...aliasNames].find((name) =>
            Object.prototype.hasOwnProperty.call(scores, name),
          );
          if (sourceName !== undefined) scores[newName] = scores[sourceName]!;
        }
        for (const alias of aliasNames) {
          if (alias !== newName) delete scores[alias];
        }
        return scores;
      })(),
    })),
  };

  // OCR errors can give the same real player a different temporary ID because
  // import assigns IDs by recognized name. Re-normalize after correcting it.
  normalizePlayerIds(updatedGroup.rounds);
  return { ok: true, group: updatedGroup, oldName, newName };
}
