import type { PdfGroup } from './PdfEventTypes';
import { normalizePlayerIds } from './PlayerIds';

export type DraftPlayerSide = 'p1' | 'p2';

export type DraftPlayerRenameResult =
  | { ok: true; group: PdfGroup; oldName: string; newName: string }
  | { ok: false; reason: 'empty-name' | 'round-not-editable' | 'match-not-found' | 'player-not-found' };

/**
 * Create an immutable group copy with one draft player's name corrected.
 * All occurrences of the selected player ID are renamed. If the corrected
 * name already exists (the common OCR-mismatch case), normalizePlayerIds
 * merges the two identities using the same name-based rule as the detail page.
 * Score snapshots keep the already-canonical name's value when both keys exist.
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
        const scores = { ...round.pdfScores };
        // If the corrected name already has a snapshot, it is the canonical
        // entry; otherwise migrate the selected player's previous score.
        if (!Object.prototype.hasOwnProperty.call(scores, newName)) {
          scores[newName] = scores[oldName]!;
        }
        delete scores[oldName];
        return scores;
      })(),
    })),
  };

  // OCR errors can give the same real player a different temporary ID because
  // import assigns IDs by recognized name. Re-normalize after correcting it.
  normalizePlayerIds(updatedGroup.rounds);
  return { ok: true, group: updatedGroup, oldName, newName };
}
