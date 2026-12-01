/**
 * 渲染前文本清洗（XSS 防线）。
 * 只负责清洗，不设置业务字符上限；长回复由模型 token 预算和输出存储管道管理。
 * 调用方确实需要截断时，才显式传入 maxChars。
 */
export const DEFAULT_REPLY_MAX_CHARS = Number.POSITIVE_INFINITY;

export function safeReply(text: string, maxChars?: number): string {
  const cleaned = text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  if (maxChars === undefined || !Number.isFinite(maxChars)) return cleaned;
  const limit = Math.max(0, Math.floor(maxChars));
  return cleaned.length > limit ? `${cleaned.slice(0, limit)}…` : cleaned;
}
