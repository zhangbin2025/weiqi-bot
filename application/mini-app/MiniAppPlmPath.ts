const PROBLEM_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const REVISION_PATTERN = /^v([1-9][0-9]*)\.json$/;

export interface ParsedPlmProblemPath {
  path: string;
  problemId: string;
  revision: number;
}

/**
 * Normalize harmless path representation differences at the iframe boundary,
 * while still accepting only one file under problems/{id}/v{revision}.json.
 */
export function parsePlmProblemPath(value: unknown): ParsedPlmProblemPath | null {
  if (typeof value !== 'string' || value.length > 512) return null;
  let normalized = value.trim();
  try {
    normalized = decodeURIComponent(normalized);
  } catch {
    return null;
  }
  normalized = normalized.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  const segments = normalized.split('/');
  if (segments.length !== 3 || segments[0] !== 'problems') return null;
  const problemId = segments[1] ?? '';
  const revisionMatch = REVISION_PATTERN.exec(segments[2] ?? '');
  if (!PROBLEM_ID_PATTERN.test(problemId) || !revisionMatch) return null;
  const revision = Number(revisionMatch[1]);
  if (!Number.isSafeInteger(revision) || revision < 1) return null;
  return { path: `problems/${problemId}/v${revision}.json`, problemId, revision };
}

/**
 * Legacy PLM clients may send a second index write after the host has already
 * appended the candidate as part of the problem-file import. Accept it only
 * when its problem list is already present remotely; never write the index here.
 */
export function isPlmIndexWriteAlreadyApplied(incomingContent: string, currentContent: string): boolean {
  let incoming: unknown;
  let current: unknown;
  try {
    incoming = JSON.parse(incomingContent);
    current = JSON.parse(currentContent);
  } catch {
    return false;
  }
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)
    || !current || typeof current !== 'object' || Array.isArray(current)) return false;
  const incomingProblems = (incoming as Record<string, unknown>)['problems'];
  const currentProblems = (current as Record<string, unknown>)['problems'];
  return Array.isArray(incomingProblems) && Array.isArray(currentProblems)
    && JSON.stringify(incomingProblems) === JSON.stringify(currentProblems);
}
