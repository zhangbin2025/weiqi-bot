/** 通用资源输入策略：长文本附件阈值与粘贴表格格式识别。 */

export const LARGE_INPUT_TEXT_THRESHOLD = 1_000;
export type PastedTableFormat = 'csv' | 'tsv';

/**
 * 识别剪贴板中的规则表格：列数一致且至少两列，并要求表头含常见字段名，
 * 或至少三行数据。CSV 引号内的逗号不计作分隔符。
 */
export function detectPastedTableFormat(value: string): PastedTableFormat | null {
  const lines = value.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length < 2) return null;
  const headerPattern = /姓名|棋手|黑方|白方|执黑|执白|黑棋|白棋|对手|对阵|台次|桌号|轮次|组别|积分|大分|排名|编号|棋号|player|black|white|round|board|table|score|name/i;
  const hasHeader = headerPattern.test(lines[0]!);
  const countFields = (line: string, delimiter: string): number => {
    let count = 1;
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i]!;
      if (char === '"') {
        if (quoted && line[i + 1] === '"') i++;
        else quoted = !quoted;
      } else if (char === delimiter && !quoted) count++;
    }
    return count;
  };
  for (const [delimiter, format] of [['\t', 'tsv'], [',', 'csv']] as const) {
    const counts = lines.map((line) => countFields(line, delimiter));
    if (counts[0]! >= 2 && counts.every((count) => count === counts[0]) && (hasHeader || lines.length >= 3)) {
      return format;
    }
  }
  return null;
}
