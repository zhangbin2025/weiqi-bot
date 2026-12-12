/**
 * 通用应用命令处理器
 * @module application/assistant/GeneralCommandHandler
 */

import type { IManagementService } from '../../services/management/IManagementService';
import type { PerformanceBrowserService } from '../../services/performance/PerformanceBrowserService';
import { buildRemoteUrl } from '../../infrastructure/network/core/ServerConfig';

export class GeneralCommandHandler {
  constructor(
    private readonly renderMessage: (content: string, actionUrl?: string, actionText?: string) => Promise<void>,
    private readonly managementService: IManagementService,
    private readonly performanceBrowserService: PerformanceBrowserService | undefined,
    private readonly remoteBase: string,
    private readonly showCountdownJump: (url: string, seconds: number, onCancel: () => void) => void,
  ) {}

  /**
   * 显示版本信息
   */
  /**
   * 显示版本信息
   */
  async handleVersion(args: string[] = []): Promise<void> {
    // 处理 upgrade 子命令
    if (args.length > 0 && args[0] === 'upgrade') {
      const upgradeType = args[1]?.toLowerCase();
      if (upgradeType === 'web') {
        await this.handleVersionUpgrade('web');
        return;
      } else if (upgradeType === 'app') {
        await this.handleVersionUpgrade('app');
        return;
      } else if (upgradeType === 'win') {
        await this.handleVersionUpgrade('win');
        return;
      } else {
        await this.renderMessage('❌ 未知的升级类型\n\n用法:\n- /version upgrade web - 刷新页面\n- /version upgrade app - 下载 Android APK\n- /version upgrade win - 下载 Windows 版本');
        return;
      }
    }

    // 默认：显示版本信息
    try {
      const versionInfo = await this.managementService.getVersion();
      const text = `📦 当前版本: ${versionInfo.version}`;
      await this.renderMessage(text);
    } catch (error) {
      console.error('[CommandHandler] Failed to get version:', error);
      await this.renderMessage('❌ 获取版本信息失败');
    }
  }

  /**
   * 处理版本升级
   * 
   * @param type 升级类型：web | app | win
   */
  /**
   * 处理版本升级
   * 
   * @param type 升级类型：web | app | win
   */
  private async handleVersionUpgrade(type: 'web' | 'app' | 'win'): Promise<void> {
    if (type === 'web') {
      // 设置升级标记
      try {
        const response = window.prompt('config:set:allow-upgrade.txt:true');
        const result = JSON.parse(response || '{}');
        
        if (result.success) {
          await this.renderMessage('✅ 已设置升级标记\n\n请重启应用以完成升级');
        } else {
          await this.renderMessage('❌ 设置升级标记失败\n\n' + (result.error || '未知错误'));
        }
      } catch (error) {
        console.error('[CommandHandler] Failed to set upgrade flag:', error);
        await this.renderMessage('❌ 设置升级标记失败\n\n' + (error instanceof Error ? error.message : '未知错误'));
      }
    } else if (type === 'app') {
      await this.renderMessage('📥 正在打开下载页面...\n\n请在浏览器中下载并安装 APK');
      window.open(buildRemoteUrl(this.remoteBase, '/apk'), '_blank');
    } else if (type === 'win') {
      await this.renderMessage('📥 正在打开下载页面...\n\n请在浏览器中下载并安装 Windows 版本');
      window.open(buildRemoteUrl(this.remoteBase, '/win'), '_blank');
    }
  }

  /**
   * 打开远程隧道服务页面
   */
  async handleRemote(): Promise<void> {
    const actionUrl = '../remote/index.html';
    const actionText = '前往 远程隧道服务页面';
    await this.renderMessage('🔗 正在打开远程隧道服务页面...', actionUrl, actionText);
    this.showCountdownJump(actionUrl, 2, () => {
      console.log('[CommandHandler] 用户取消了远程服务页面跳转');
    });
  }

  /**
   * 显示命令帮助
   */
  async handleCommandHelp(): Promise<void> {
    const commands = this.managementService.getAvailableCommands();
    const env = this.managementService.checkEnvironment();
    
    let text = '📚 可用命令\n\n';
    
    // 基础命令
    const basicCommands = commands.filter(cmd => !cmd.appOnly);
    if (basicCommands.length > 0) {
      text += '**基础命令**\n';
      for (const cmd of basicCommands) {
        text += `- ${cmd.command}: ${cmd.description}\n`;
      }
      text += '\n';
    }
    
    // App 专属命令
    if (env.isApp) {
      const appCommands = commands.filter(cmd => cmd.appOnly);
      if (appCommands.length > 0) {
        text += '**任务管理**（仅 App 环境）\n';
        for (const cmd of appCommands) {
          text += `- ${cmd.command}: ${cmd.description}\n`;
        }
      }
    }
    
    await this.renderMessage(text);
  }

  /**
   * 处理性能命令
   */
  async handlePerf(): Promise<void> {
    // 检查环境
    const env = this.managementService.checkEnvironment();
    if (!env.isApp) {
      await this.renderMessage('❌ 性能监控功能仅在 App 中可用');
      return;
    }

    // 检查服务是否可用
    if (!this.performanceBrowserService) {
      await this.renderMessage('❌ 性能服务不可用');
      return;
    }

    try {
      const result = await this.performanceBrowserService.showOverview();
      await this.renderMessage(result);
    } catch (error) {
      console.error('[CommandHandler] Failed to handle perf:', error);
      await this.renderMessage(`❌ 查询性能信息失败: ${error instanceof Error ? error.message : '未知错误'}`);
    }
  }

  /**
   * 打开调试日志页面（3 秒倒计时跳转）。
   * 旧版 /debug on|off 用于开关 KataGo Worker 调试日志，该接口已随
   * weiqi-worker 上游对接彻底移除，故不再保留开关分支。
   */
  async handleDebug(): Promise<void> {
    const actionUrl = '../debug/index.html';
    const actionText = '前往 调试日志';
    await this.renderMessage('🐛 即将打开调试日志页面', actionUrl, actionText);
    this.showCountdownJump(actionUrl, 3, () => {
      // 用户取消跳转
      console.log('[CommandHandler] 用户取消了调试页面跳转');
    });
  }
}
