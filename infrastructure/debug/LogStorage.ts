/**
 * 日志存储
 * @description 使用 LocalStorage 持久化有界日志，并合并写入以避免阻塞主线程。
 */

export interface LogEntry {
  timestamp: number;
  level: 'INFO' | 'WARN' | 'ERROR' | 'DEBUG';
  tag: string;
  message: string;
}

export interface LogFilter {
  level?: string;
  tag?: string;
  limit?: number;
}

export interface LogStats {
  total: number;
  error: number;
  warn: number;
  info: number;
  debug: number;
}

export class LogStorage {
  private static readonly STORAGE_KEY = 'weiqi-debug-logs';
  private static readonly MAX_LOGS = 300;
  private static readonly MAX_MESSAGE_LENGTH = 3000;
  private static readonly MAX_STORAGE_CHARS = 200 * 1024;
  private static readonly SAVE_DELAY_MS = 500;

  private logs: LogEntry[] = [];
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private persistenceDisabled = false;

  constructor() {
    this.loadFromStorage();
  }

  addLog(log: LogEntry): void {
    if (this.logs.length >= LogStorage.MAX_LOGS) {
      this.logs.shift();
    }

    this.logs.push({
      timestamp: Number.isFinite(log.timestamp) ? log.timestamp : Date.now(),
      level: log.level,
      tag: String(log.tag ?? '').slice(0, 100),
      message: String(log.message ?? '').slice(0, LogStorage.MAX_MESSAGE_LENGTH),
    });
    this.scheduleSave();
  }

  getLogs(filter?: LogFilter): LogEntry[] {
    let result = [...this.logs];

    if (filter?.level) result = result.filter(log => log.level === filter.level);
    if (filter?.tag) result = result.filter(log => log.tag.includes(filter.tag!));
    if (filter?.limit && filter.limit > 0) result = result.slice(-filter.limit);

    return result;
  }

  clearLogs(): void {
    this.logs = [];
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }

    try {
      localStorage.removeItem(LogStorage.STORAGE_KEY);
      this.persistenceDisabled = false;
    } catch {
      // 日志存储不可用时静默降级，不能反过来制造新的控制台错误。
      this.persistenceDisabled = true;
    }
  }

  getStats(): LogStats {
    return {
      total: this.logs.length,
      error: this.logs.filter(l => l.level === 'ERROR').length,
      warn: this.logs.filter(l => l.level === 'WARN').length,
      info: this.logs.filter(l => l.level === 'INFO').length,
      debug: this.logs.filter(l => l.level === 'DEBUG').length,
    };
  }

  private loadFromStorage(): void {
    try {
      const data = localStorage.getItem(LogStorage.STORAGE_KEY);
      if (!data) return;

      // 清理旧版本可能遗留的超大日志，避免每次启动都解析巨型 JSON。
      if (data.length > LogStorage.MAX_STORAGE_CHARS) {
        localStorage.removeItem(LogStorage.STORAGE_KEY);
        return;
      }

      const parsed: unknown = JSON.parse(data);
      if (!Array.isArray(parsed)) {
        localStorage.removeItem(LogStorage.STORAGE_KEY);
        return;
      }

      this.logs = parsed
        .filter((item): item is LogEntry =>
          !!item &&
          typeof item === 'object' &&
          typeof item.message === 'string' &&
          ['INFO', 'WARN', 'ERROR', 'DEBUG'].includes(item.level)
        )
        .slice(-LogStorage.MAX_LOGS)
        .map(item => ({
          timestamp: Number.isFinite(item.timestamp) ? item.timestamp : Date.now(),
          level: item.level,
          tag: String(item.tag ?? '').slice(0, 100),
          message: item.message.slice(0, LogStorage.MAX_MESSAGE_LENGTH),
        }));

      if (parsed.length !== this.logs.length) this.scheduleSave();
    } catch {
      // 读取或清理失败不应通过 console.error 再次进入日志捕获器。
      this.logs = [];
      try {
        localStorage.removeItem(LogStorage.STORAGE_KEY);
      } catch {
        this.persistenceDisabled = true;
      }
    }
  }

  private scheduleSave(): void {
    if (this.persistenceDisabled) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveToStorage();
    }, LogStorage.SAVE_DELAY_MS);
  }

  private saveToStorage(): void {
    if (this.persistenceDisabled) return;

    try {
      let payload = JSON.stringify(this.logs);

      // 按字符数控制存储体积；优先保留最新日志。
      while (payload.length > LogStorage.MAX_STORAGE_CHARS && this.logs.length > 1) {
        this.logs.shift();
        payload = JSON.stringify(this.logs);
      }

      localStorage.setItem(LogStorage.STORAGE_KEY, payload);
    } catch {
      // 配额不足时再缩减一次；失败后关闭本次页面生命周期内的持久化。
      try {
        this.logs = this.logs.slice(-50);
        localStorage.setItem(LogStorage.STORAGE_KEY, JSON.stringify(this.logs));
      } catch {
        this.persistenceDisabled = true;
      }
    }
  }
}
