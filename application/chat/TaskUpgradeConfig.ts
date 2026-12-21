/**
 * Agent 自动升级为任务的阈值配置。
 *
 * 统计 ToolLoop 中已完成的实质决策次数；repairable / preparatory 观察不计数。
 * 默认关闭自动升级；用户可显式设置阈值开启。
 */
export const DEFAULT_TASK_UPGRADE_THRESHOLD: number | null = null;
export const MIN_TASK_UPGRADE_THRESHOLD = 1;
export const MAX_TASK_UPGRADE_THRESHOLD = 500;

const STORAGE_KEY = 'weiqi.llm.taskUpgradeThreshold.v1';
let memoryValue: number | null | undefined;

function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; }
  catch { return null; }
}

function normalize(value: number | null): number | null {
  if (value === null) return null;
  return Number.isSafeInteger(value) && value >= MIN_TASK_UPGRADE_THRESHOLD && value <= MAX_TASK_UPGRADE_THRESHOLD
    ? value
    : DEFAULT_TASK_UPGRADE_THRESHOLD;
}

export function loadTaskUpgradeThreshold(): number | null {
  if (memoryValue !== undefined) return memoryValue;
  const s = storage();
  if (!s) return memoryValue === undefined ? DEFAULT_TASK_UPGRADE_THRESHOLD : memoryValue;
  try {
    const raw = s.getItem(STORAGE_KEY);
    if (raw === null) return memoryValue === undefined ? DEFAULT_TASK_UPGRADE_THRESHOLD : memoryValue;
    if (raw.toLowerCase() === 'off') return null;
    const value = Number(raw);
    if (Number.isSafeInteger(value) && value >= MIN_TASK_UPGRADE_THRESHOLD && value <= MAX_TASK_UPGRADE_THRESHOLD) {
      return value;
    }
  } catch { /* use memory fallback */ }
  return memoryValue === undefined ? DEFAULT_TASK_UPGRADE_THRESHOLD : memoryValue;
}

export function saveTaskUpgradeThreshold(value: number | null): void {
  memoryValue = normalize(value);
  try {
    const s = storage();
    if (s) s.setItem(STORAGE_KEY, memoryValue === null ? 'off' : String(memoryValue));
  } catch { /* memory fallback remains effective */ }
}

/** 仅供测试：恢复默认阈值。 */
export function resetTaskUpgradeThresholdForTest(): void {
  memoryValue = undefined;
  try { storage()?.removeItem(STORAGE_KEY); } catch { /* ignore */ }
}
