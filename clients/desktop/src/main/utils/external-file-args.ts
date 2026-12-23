import * as fs from 'fs';
import * as path from 'path';

/** 从 Electron 启动参数中提取第一个真实存在的普通文件路径。 */
export function extractExternalFileFromArgs(args: string[]): string | null {
  // Electron process.argv / second-instance commandLine 的第一个元素是可执行文件路径。
  for (const arg of args.slice(1)) {
    if (!arg || arg.startsWith('-')) continue;
    const candidate = path.resolve(arg);
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // Ignore Electron switches, executable paths and stale file arguments.
    }
  }
  return null;
}
