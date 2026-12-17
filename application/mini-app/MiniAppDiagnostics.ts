import type { MiniAppDiagnosticEntry } from './MiniAppTypes';

export const MINI_APP_DEBUG_TTL_MS = 30 * 60 * 1000;
export const MINI_APP_DEBUG_LOG_LIMIT = 200;

const MAX_MESSAGE_LENGTH = 500;

/** 统一截断和归一化诊断数据，避免日志携带大段业务内容。 */
export function createMiniAppDiagnostic(
  entry: Omit<MiniAppDiagnosticEntry, 'timestamp'> & { timestamp?: number },
): MiniAppDiagnosticEntry {
  return {
    ...entry,
    timestamp: entry.timestamp ?? Date.now(),
    ...(entry.message !== undefined ? { message: entry.message.slice(0, MAX_MESSAGE_LENGTH) } : {}),
  };
}

/** 保留最近的有限条目，诊断日志不随小程序运行时间无限增长。 */
export function appendMiniAppDiagnostics(
  current: readonly MiniAppDiagnosticEntry[],
  incoming: MiniAppDiagnosticEntry,
): MiniAppDiagnosticEntry[] {
  return [...current, incoming].slice(-MINI_APP_DEBUG_LOG_LIMIT);
}
