/**
 * 存储相关命令处理。
 *
 * 负责 /store 命令的参数解析、存储浏览和导入确认；
 * 命令结果通过宿主回调输出，避免依赖完整 CommandHandler。
 */
import type { IStorageService } from '../../services/storage/IStorageService';
import type { StorageBrowserService } from '../../services/storage/StorageBrowserService';
import type { IDialog } from '../../presentation/core/interfaces/IDialog';

export class StorageCommandHandler {
  constructor(
    private readonly renderMessage: (content: string) => Promise<void>,
    private readonly storageService?: IStorageService,
    private readonly storageBrowserService?: StorageBrowserService,
    private readonly dialog?: IDialog,
  ) {}

  /**
   * 处理存储命令
   * 
   * - /store: 显示存储概览
   * - /store ls [type]: 列出存储内容
   * - /store get <type> <key>: 获取存储值
   * - /store clear [type]: 清空指定存储
   */
  async handleStore(action?: string): Promise<void> {
    // 如果有 StorageBrowserService，使用新实现
    if (this.storageBrowserService) {
      await this.handleStoreWithBrowser(action);
      return;
    }

    // 兼容旧实现（如果没有 StorageBrowserService）
    if (!this.storageService) {
      await this.renderMessage('❌ 存储服务不可用');
      return;
    }

    // 处理清空缓存操作
    if (action && action.startsWith('clear')) {
      try {
        await this.storageService.clearCache();
        
        // 清理成功后立即刷新页面，不等 renderMessage（避免其他代码访问已关闭的数据库）
        // App 环境：调用 prompt 通知 Android 刷新
        if (typeof navigator !== 'undefined' && navigator.userAgent.includes('WeiqiApp')) {
          prompt('debug:refresh');
        } else {
          setTimeout(() => window.location.reload(), 100);
        }
      } catch (error) {
        // 如果只是 IndexedDB 关闭错误，忽略它并立即刷新
        const errorMsg = error instanceof Error ? error.message : String(error);
        if (errorMsg.includes('closed database') || errorMsg.includes('InvalidStateError')) {
          console.log('[CommandHandler] Cache cleared, refreshing...');
          if (typeof navigator !== 'undefined' && navigator.userAgent.includes('WeiqiApp')) {
            try { prompt('debug:refresh'); } catch (e) {}
          } else {
            setTimeout(() => window.location.reload(), 100);
          }
          return;
        }
        
        console.error('[CommandHandler] Failed to clear cache:', error);
        try {
          await this.renderMessage(`❌ 清空缓存失败: ${errorMsg}`);
        } catch (e) {}
      }
      return;
    }

    // 显示存储概览
    try {
      const info = await this.storageService.getStorageInfo();
      
      // 检测是否在 App 环境（通过 userAgent）
      const isApp = typeof navigator !== 'undefined' && navigator.userAgent.includes('WeiqiApp');
      
      let text = '## 💾 存储概览\n\n';
      text += '| 存储类型 | 大小 |\n';
      text += '|---------|------|\n';
      
      if (isApp) {
        // App 端：显示 App 存储 + Web 存储
        const detailedInfo = info as any; // DetailedStorageInfo
        text += `| App 内部存储 | ${this.storageService.formatSize(detailedInfo.appFilesSize || 0)} |\n`;
        text += `| App 缓存存储 | ${this.storageService.formatSize(detailedInfo.appCacheSize || 0)} |\n`;
        text += `| Web 浏览器缓存 | ${this.storageService.formatSize(info.cacheSize)} |\n`;
        text += `| Web IndexedDB | ${this.storageService.formatSize(info.idbSize)} |\n`;
        text += `| Web LocalStorage | ${this.storageService.formatSize(info.localStorageSize)} |\n`;
        text += `| Web SessionStorage | ${this.storageService.formatSize(info.sessionStorageSize)} |\n`;
      } else {
        // Web 端：只显示 Web 存储
        text += `| 浏览器缓存 | ${this.storageService.formatSize(info.cacheSize)} |\n`;
        text += `| IndexedDB | ${this.storageService.formatSize(info.idbSize)} |\n`;
        text += `| LocalStorage | ${this.storageService.formatSize(info.localStorageSize)} |\n`;
        text += `| SessionStorage | ${this.storageService.formatSize(info.sessionStorageSize)} |\n`;
      }
      
      text += `\n**总计**: ${this.storageService.formatSize(info.totalSize)}\n`;
      text += `<br>`;
      text += '[🗑️ 清空缓存](store-clear:cache)';
      
      await this.renderMessage(text);
    } catch (error) {
      console.error('[CommandHandler] Failed to get storage info:', error);
      await this.renderMessage(`❌ 查询存储信息失败: ${error instanceof Error ? error.message : '未知错误'}`);
    }
  }

  /**
   * 使用 StorageBrowserService 处理存储命令
   */
  private async handleStoreWithBrowser(action?: string): Promise<void> {
    if (!this.storageBrowserService) {
      await this.renderMessage('❌ 存储浏览服务不可用');
      return;
    }

    const parts = action?.split(/\s+/) || [];
    const subCmd = parts[0];

    try {
      switch (subCmd) {
        case 'ls':
          await this.handleStoreList(parts.slice(1));
          break;
        case 'get':
          await this.handleStoreGet(parts.slice(1));
          break;
        case 'clear':
          await this.handleStoreClear(parts.slice(1));
          break;
        case 'export':
          await this.handleStoreExport();
          break;
        case 'import':
          await this.handleStoreImport();
          break;
        default:
          {
          // 显示概览
          const overview = await this.storageBrowserService.showOverview();
          await this.renderMessage(overview);
          }
      }
    } catch (error) {
      console.error('[CommandHandler] Failed to handle store command:', error);
      await this.renderMessage(`❌ 执行存储命令失败: ${error instanceof Error ? error.message : '未知错误'}`);
    }
  }

  /**
   * 处理 /store ls 命令
   */
  private async handleStoreList(args: string[]): Promise<void> {
    if (!this.storageBrowserService) return;

    const type = args[0];
    const limit = this.parseArg(args, '--limit', 10);
    const offset = this.parseArg(args, '--offset', 0);

    switch (type) {
      case 'local':
        await this.renderMessage(await this.storageBrowserService.listLocalStorage());
        break;
      case 'session':
        await this.renderMessage(await this.storageBrowserService.listSessionStorage());
        break;
      case 'idb':
        if (args[1]) {
          if (args[2]) {
            // /store ls idb <dbname> <storename>
            await this.renderMessage(
              await this.storageBrowserService.listIndexedDBData(args[1], args[2], limit, offset)
            );
          } else {
            // /store ls idb <dbname>
            await this.renderMessage(
              await this.storageBrowserService.listIndexedDBObjectStores(args[1])
            );
          }
        } else {
          // /store ls idb
          await this.renderMessage(await this.storageBrowserService.listIndexedDB());
        }
        break;
      case 'cache':
        if (args[1]) {
          // /store ls cache <name>
          await this.renderMessage(
            await this.storageBrowserService.listCacheRequests(args[1], limit, offset)
          );
        } else {
          // /store ls cache
          await this.renderMessage(await this.storageBrowserService.listCacheStorage());
        }
        break;
      default:
        {
        // 显示帮助
        let help = '📋 存储浏览命令\n\n';
        help += '**列出存储内容**\n';
        help += '- `/store ls local` - 列出 LocalStorage\n';
        help += '- `/store ls session` - 列出 SessionStorage\n';
        help += '- `/store ls idb [dbname] [store]` - 列出 IndexedDB\n';
        help += '- `/store ls cache [name]` - 列出 Cache Storage\n';
        help += '\n**分页参数**\n';
        help += '- `--limit <n>` - 每页显示条数（默认 10）\n';
        help += '- `--offset <n>` - 偏移量（默认 0）\n';
        await this.renderMessage(help);
        }
    }
  }

  /**
   * 处理 /store get 命令
   */
  private async handleStoreGet(args: string[]): Promise<void> {
    if (!this.storageBrowserService) return;

    const type = args[0];

    switch (type) {
      case 'local':
        if (args[1]) {
          await this.renderMessage(
            await this.storageBrowserService.getLocalStorageItem(args[1])
          );
        } else {
          await this.renderMessage('❌ 请指定 key\n\n用法: `/store get local <key>`');
        }
        break;
      case 'session':
        if (args[1]) {
          await this.renderMessage(
            await this.storageBrowserService.getSessionStorageItem(args[1])
          );
        } else {
          await this.renderMessage('❌ 请指定 key\n\n用法: `/store get session <key>`');
        }
        break;
      case 'idb':
        if (args[1] && args[2] && args[3]) {
          // /store get idb <db> <store> <key>
          const key = this.parseKey(args[3]);
          await this.renderMessage(
            await this.storageBrowserService.getIndexedDBItem(args[1], args[2], key)
          );
        } else {
          await this.renderMessage(
            '❌ 参数不足\n\n用法: `/store get idb <dbname> <storename> <key>`'
          );
        }
        break;
      case 'cache':
        if (args[1] && args[2]) {
          // /store get cache <name> <url>
          await this.renderMessage(
            await this.storageBrowserService.getCacheResponse(args[1], args.slice(2).join(' '))
          );
        } else {
          await this.renderMessage(
            '❌ 参数不足\n\n用法: `/store get cache <cacheName> <url>`'
          );
        }
        break;
      default:
        {
        let help = '📋 获取存储值\n\n';
        help += '**命令格式**\n';
        help += '- `/store get local <key>` - 获取 LocalStorage 值\n';
        help += '- `/store get session <key>` - 获取 SessionStorage 值\n';
        help += '- `/store get idb <db> <store> <key>` - 获取 IndexedDB 值\n';
        help += '- `/store get cache <name> <url>` - 获取 Cache Storage 响应\n';
        await this.renderMessage(help);
        }
    }
  }

  /**
   * 处理 /store clear 命令
   */
  private async handleStoreClear(args: string[]): Promise<void> {
    if (!this.storageBrowserService) return;

    const type = args[0];

    switch (type) {
      case 'local':
        await this.renderMessage(await this.storageBrowserService.clearLocalStorage());
        break;
      case 'session':
        await this.renderMessage(await this.storageBrowserService.clearSessionStorage());
        break;
      case 'idb':
        await this.renderMessage(await this.storageBrowserService.clearIndexedDB(args[1]));
        break;
      case 'cache':
        await this.renderMessage(await this.storageBrowserService.clearCacheStorage(args[1]));
        break;
      default:
        {
        // 默认清空所有缓存
        const result = await this.storageBrowserService.clearAllCache();
        
        // 如果成功清空，立即刷新页面（不等 renderMessage，避免其他代码访问已关闭的数据库）
        if (result.includes('✅')) {
          if (typeof navigator !== 'undefined' && navigator.userAgent.includes('WeiqiApp')) {
            try { prompt('debug:refresh'); } catch (e) {}
          } else {
            setTimeout(() => window.location.reload(), 100);
          }
          return;
        }
        await this.renderMessage(result);
        }
    }
  }

  /**
   * 处理 /store export 命令
   */
  private async handleStoreExport(): Promise<void> {
    if (!this.storageBrowserService) return;
    const result = await this.storageBrowserService.exportUserData();
    await this.renderMessage(result);
  }

  /**
   * 处理 /store import 命令
   */
  private async handleStoreImport(): Promise<void> {
    if (!this.storageBrowserService) return;
    
    // 使用自定义对话框
    if (this.dialog) {
      const confirmed = await this.dialog.show({
        type: 'confirm',
        title: '导入用户数据',
        content: '导入会清空现有数据，是否继续？',
        confirmText: '确定',
        cancelText: '取消'
      });
      
      if (!confirmed) {
        await this.renderMessage('❌ 导入已取消');
        return;
      }
    } else {
      // 没有宿主对话框时安全取消，不退回浏览器原生弹窗。
      await this.renderMessage('当前环境无法显示确认对话框，已取消导入。');
      return;
    }
    
    const result = await this.storageBrowserService.importUserData();
    await this.renderMessage(result);
  }

  /**
   * 解析命令参数
   */
  private parseArg(args: string[], flag: string, defaultValue: number): number {
    const index = args.indexOf(flag);
    if (index !== -1 && index + 1 < args.length) {
      const nextArg = args[index + 1];
      const value = nextArg ? parseInt(nextArg, 10) : defaultValue;
      return isNaN(value) ? defaultValue : value;
    }
    return defaultValue;
  }

  /**
   * 解析 key 参数（支持数字和字符串）
   */
  private parseKey(keyStr: string): any {
    // 尝试解析为数字
    const num = parseInt(keyStr, 10);
    if (!isNaN(num)) {
      return num;
    }
    // 尝试解析为 JSON
    try {
      return JSON.parse(keyStr);
    } catch {
      // 返回原始字符串
      return keyStr;
    }
  }
}
