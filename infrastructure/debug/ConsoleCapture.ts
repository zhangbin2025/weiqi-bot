/**
 * Console 捕获器
 * @description 捕获 console.log/info/warn/error，存储到 LogStorage
 */

import { LogStorage, LogEntry } from './LogStorage';

export class ConsoleCapture {
  private static instance: ConsoleCapture | null = null;

  private originalConsole: {
    log: typeof console.log;
    info: typeof console.info;
    warn: typeof console.warn;
    error: typeof console.error;
    debug: typeof console.debug;
  };

  private storage: LogStorage;
  private enabled = true;
  private capturing = false;

  private constructor(storage: LogStorage) {
    this.storage = storage;
    this.originalConsole = {
      log: console.log.bind(console),
      info: console.info.bind(console),
      warn: console.warn.bind(console),
      error: console.error.bind(console),
      debug: console.debug.bind(console),
    };
  }

  static init(storage: LogStorage): ConsoleCapture {
    if (this.instance) return this.instance;

    this.instance = new ConsoleCapture(storage);
    this.instance.install();
    return this.instance;
  }

  private install(): void {
    console.log = (...args: any[]) => {
      this.originalConsole.log(...args);
      this.capture('INFO', args);
    };
    console.info = (...args: any[]) => {
      this.originalConsole.info(...args);
      this.capture('INFO', args);
    };
    console.warn = (...args: any[]) => {
      this.originalConsole.warn(...args);
      this.capture('WARN', args);
    };
    console.error = (...args: any[]) => {
      this.originalConsole.error(...args);
      this.capture('ERROR', args);
    };
    console.debug = (...args: any[]) => {
      this.originalConsole.debug(...args);
      this.capture('DEBUG', args);
    };
  }

  private capture(level: LogEntry['level'], args: any[]): void {
    if (!this.enabled || this.capturing) return;

    this.capturing = true;
    try {
      const message = args.map(arg => {
        if (typeof arg === 'string') return arg;
        try {
          return JSON.stringify(arg);
        } catch {
          return String(arg);
        }
      }).join(' ');

      this.storage.addLog({
        timestamp: Date.now(),
        level,
        tag: 'Console',
        message,
      });
    } catch {
      // 捕获器必须是旁路功能，任何异常都不能影响业务或再次输出日志。
    } finally {
      this.capturing = false;
    }
  }

  enable(): void {
    this.enabled = true;
  }

  disable(): void {
    this.enabled = false;
  }

  destroy(): void {
    console.log = this.originalConsole.log;
    console.info = this.originalConsole.info;
    console.warn = this.originalConsole.warn;
    console.error = this.originalConsole.error;
    console.debug = this.originalConsole.debug;
    ConsoleCapture.instance = null;
  }
}
