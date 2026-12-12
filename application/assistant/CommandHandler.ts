/**
 * 命令处理器
 * @module application/assistant/CommandHandler
 */

import type { IMessageRenderer } from './IMessageRenderer';
import type { ChatHistoryManager } from './ChatHistoryManager';
import type { IManagementService } from '../../services/management/IManagementService';
import type { IStorageService } from '../../services/storage/IStorageService';
import type { StorageBrowserService } from '../../services/storage/StorageBrowserService';
import type { PerformanceBrowserService } from '../../services/performance/PerformanceBrowserService';
import type { IDialog } from '../../presentation/core/interfaces/IDialog';
import { DEFAULT_REMOTE_BASE, buildRemoteUrl } from '../../infrastructure/network/core/ServerConfig';
import { isLLMCommand, handleLLMCommand } from './LLMCommand';
import { isProxyCommand, handleProxyCommand } from './ProxyCommand';
import { createMessageId } from './MessageId';
import { StorageCommandHandler } from './StorageCommandHandler';

/**
 * 命令处理器配置
 */
export interface CommandHandlerConfig {
  messageRenderer: IMessageRenderer;
  chatHistoryManager: ChatHistoryManager;
  managementService: IManagementService;
  /** 远程资源服务器基础 URL，默认 https://bot.weiqi.lol */
  remoteBase?: string;
  storageService?: IStorageService;
  storageBrowserService?: StorageBrowserService | undefined;
  performanceBrowserService?: PerformanceBrowserService | undefined;
  dialog?: IDialog | undefined;
  openLLMConfigureDialog?: (() => void) | undefined;
}

/**
 * 命令处理器
 * 
 * 处理以 "/" 开头的命令，例如：
 * - /version: 显示版本信息
 * - /task: 显示后台任务列表
 * - /schedule: 显示定时计划列表
 * - /perf: 显示性能概览
 * - /help: 显示命令帮助
 */
export class CommandHandler {
  private messageRenderer: IMessageRenderer;
  private chatHistoryManager: ChatHistoryManager;
  private managementService: IManagementService;
  private remoteBase: string;
  private readonly storageCommandHandler: StorageCommandHandler;
  private performanceBrowserService: PerformanceBrowserService | undefined;
  private openLLMConfigureDialog: (() => void) | undefined;

  constructor(config: CommandHandlerConfig) {
    this.messageRenderer = config.messageRenderer;
    this.chatHistoryManager = config.chatHistoryManager;
    this.managementService = config.managementService;
    this.remoteBase = config.remoteBase ?? DEFAULT_REMOTE_BASE;
    this.storageCommandHandler = new StorageCommandHandler(
      (content) => this.renderMessage(content),
      config.storageService,
      config.storageBrowserService,
      config.dialog,
    );
    this.performanceBrowserService = config.performanceBrowserService;
    this.openLLMConfigureDialog = config.openLLMConfigureDialog;
  }

  /** 替换延迟初始化完成后的历史管理器。 */
  setChatHistoryManager(chatHistoryManager: ChatHistoryManager): void {
    this.chatHistoryManager = chatHistoryManager;
  }

  /**
   * 处理命令
   * 
   * @param command 用户输入的命令（以 "/" 开头）
   * @returns 是否处理了命令
   */
  async handleCommand(command: string): Promise<boolean> {
    // /llm 在通用命令转小写前处理；命令模块负责敏感参数脱敏与历史消息。
    if (isLLMCommand(command)) {
      return await handleLLMCommand(command, {
        renderMessage: (content) => this.renderMessage(content),
        openConfigureDialog: this.openLLMConfigureDialog,
        downloadFile: (filename, content, mimeType) => {
          const blob = new Blob([content], { type: mimeType });
          const url = URL.createObjectURL(blob);
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = filename;
          anchor.style.display = 'none';
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        },
      });
    }

    // /proxy 同样必须在 toLowerCase 之前用原始串处理：URL 路径大小写敏感。
    if (isProxyCommand(command)) {
      return await handleProxyCommand(command, {
        renderMessage: (content) => this.renderMessage(content),
      });
    }

    const cmd = command.trim().toLowerCase();
    
    // 检查是否是命令
    if (!cmd.startsWith('/')) {
      return false;
    }

    // 解析命令和参数
    const parts = cmd.split(/\s+/);
    const mainCmd = parts[0];
    const args = parts.slice(1);

    switch (mainCmd) {
      case '/version':
        await this.showVersion(args);
        break;
      case '/task':
        await this.showTaskList();
        break;
      case '/schedule':
        await this.showScheduleList(args.join(' '));
        break;
      case '/store':
        await this.storageCommandHandler.handleStore(args.join(' '));
        break;
      case '/perf':
        await this.handlePerf();
        break;
      case '/debug':
        await this.handleDebug();
        break;
      case '/remote':
        await this.handleRemote();
        break;
      case '/help':
        await this.showCommandHelp();
        break;
      default:
        await this.renderMessage(`❌ 未知命令: ${mainCmd}\n\n输入 /help 查看可用命令`);
    }

    return true;
  }

  /**
   * 显示版本信息
   */
  /**
   * 显示版本信息
   */
  private async showVersion(args: string[] = []): Promise<void> {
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
   * 显示后台任务列表
   */
  private async showTaskList(): Promise<void> {
    const env = this.managementService.checkEnvironment();
    
    // 检查环境
    if (!env.canManageTasks) {
      await this.renderMessage('❌ 后台任务功能仅在 App 中可用');
      return;
    }

    try {
      const tasks = await this.managementService.getTaskList();
      
      let text: string;
      if (tasks.length === 0) {
        text = '📋 后台任务列表\n\n暂无后台任务';
      } else {
        text = `📋 后台任务列表\n\n`;
        for (const task of tasks) {
          text += `**任务 ID**: ${task.id}\n`;
          text += `- 状态: ${this.managementService.formatTaskStatus(task.status)}\n`;
          text += `- 进度: ${task.progress || 0}%\n`;
          if (task.progressMessage) {
            text += `- 详情: ${task.progressMessage}\n`;
          }
          text += `\n`;
        }
      }
      
      await this.renderMessage(text);
    } catch (error) {
      console.error('[CommandHandler] Failed to list tasks:', error);
      await this.renderMessage(`❌ 查询任务列表失败: ${error instanceof Error ? error.message : '未知错误'}`);
    }
  }

  /**
   * 显示定时计划列表
   * 
   * @param action 操作类型：delete <scheduleId> | result <scheduleId>
   */
  private async showScheduleList(action?: string): Promise<void> {
    const env = this.managementService.checkEnvironment();
    
    // 检查环境
    if (!env.canManageSchedules) {
      await this.renderMessage('❌ 定时任务功能仅在 App 中可用');
      return;
    }

    try {
      // 处理删除操作
      if (action && action.startsWith('delete ')) {
        const scheduleId = action.substring(7).trim();
        await this.managementService.deleteSchedule(scheduleId);
        await this.renderMessage(`✅ 已删除定时计划\n\n计划 ID: ${scheduleId}`);
      } else if (action && action.startsWith('result ')) {
        // 处理查看结果操作
        const scheduleId = action.substring(7).trim();
        await this.showScheduleResult(scheduleId);
      } else if (action && action.startsWith('run ')) {
        // 处理立即执行操作
        const scheduleId = action.substring(4).trim();
        await this.managementService.runScheduleNow(scheduleId);
        await this.renderMessage(`✅ 已立即执行定时计划\n\n计划 ID: ${scheduleId}`);
      } else {
        // 显示列表
        const schedules = await this.managementService.getScheduleList();
        
        let text: string;
        if (schedules.length === 0) {
          text = '📋 定时计划列表\n\n暂无定时计划';
        } else {
          text = `📋 定时计划列表（共 ${schedules.length} 个）\n\n`;
          for (const schedule of schedules) {
            text += `**${schedule.id}**\n`;
            text += `├ 类型: ${schedule.type}\n`;
            text += `├ 频率: ${this.managementService.formatFrequency(schedule.frequency)}`;
            if (schedule.frequency === 'weekly' && schedule.dayOfWeek) {
              const weekDays = ['一', '二', '三', '四', '五', '六', '日'];
              text += `（周${weekDays[schedule.dayOfWeek - 1]}）`;
            } else if (schedule.frequency === 'monthly' && schedule.dayOfMonth) {
              text += `（${schedule.dayOfMonth}号）`;
            }
            text += `\n`;
            
            // 显示参数
            if (schedule.params && Object.keys(schedule.params).length > 0) {
              const paramStrs = Object.entries(schedule.params)
                .filter(([key]) => key !== 'text') // 过滤掉 text 参数
                .map(([key, value]) => `${key}=${value}`);
              if (paramStrs.length > 0) {
                text += `├ 参数: ${paramStrs.join(', ')}\n`;
              }
            }
            
            // 显示最后执行时间
            if (schedule.lastRunDate) {
              const lastRunTime = schedule.lastRunTime 
                ? new Date(schedule.lastRunTime).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
                : '';
              text += `├ 最后执行: ${schedule.lastRunDate}${lastRunTime ? ` ${lastRunTime}` : ''}\n`;
            }
            
            // 操作链接
            text += `└ [▶️ 立即执行](schedule-run:${schedule.id})`;
            text += ` | [🗑️ 删除](schedule-delete:${schedule.id})`;
            if (schedule.lastResult) {
              text += ` | [📋 查看结果](schedule-result:${schedule.id})`;
            }
            text += `\n\n`;
          }
        }
        
        await this.renderMessage(text);
      }
    } catch (error) {
      console.error('[CommandHandler] Failed to handle schedule:', error);
      await this.renderMessage(`❌ 查询定时计划失败: ${error instanceof Error ? error.message : '未知错误'}`);
    }
  }

  /**
   * 显示定时计划执行结果详情
   */
  private async showScheduleResult(scheduleId: string): Promise<void> {
    try {
      const schedules = await this.managementService.getScheduleList();
      const schedule = schedules.find(s => s.id === scheduleId);
      
      if (!schedule) {
        await this.renderMessage(`❌ 未找到定时计划\n\n计划 ID: ${scheduleId}`);
        return;
      }
      
      if (!schedule.lastResult) {
        await this.renderMessage(`📋 暂无执行结果\n\n计划 ID: ${scheduleId}`);
        return;
      }
      
      const statusIcon = schedule.lastResult.status === 'completed' ? '✅' : '❌';
      const resultTime = schedule.lastResult.completedAt 
        ? new Date(schedule.lastResult.completedAt).toLocaleString('zh-CN')
        : '';
      
      let text = `📋 执行结果详情\n\n`;
      text += `**计划**: ${scheduleId}\n`;
      text += `**状态**: ${statusIcon} ${schedule.lastResult.status === 'completed' ? '成功' : '失败'}\n`;
      text += `**标题**: ${schedule.lastResult.title || '完成'}\n`;
      if (resultTime) {
        text += `**时间**: ${resultTime}\n`;
      }
      text += `<br>`;
      if (schedule.lastResult.message) {
        text += schedule.lastResult.message;
      }
      
      await this.renderMessage(text);
    } catch (error) {
      console.error('[CommandHandler] Failed to show schedule result:', error);
      await this.renderMessage(`❌ 查询执行结果失败: ${error instanceof Error ? error.message : '未知错误'}`);
    }
  }

  /**
   * 打开远程隧道服务页面
   */
  private async handleRemote(): Promise<void> {
    const actionUrl = '../remote/index.html';
    const actionText = '前往 远程隧道服务页面';
    await this.renderMessage('🔗 正在打开远程隧道服务页面...', actionUrl, actionText);
    this.messageRenderer.showCountdownJump(actionUrl, 2, () => {
      console.log('[CommandHandler] 用户取消了远程服务页面跳转');
    });
  }

  /**
   * 显示命令帮助
   */
  private async showCommandHelp(): Promise<void> {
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
  private async handlePerf(): Promise<void> {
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
  private async handleDebug(): Promise<void> {
    const actionUrl = '../debug/index.html';
    const actionText = '前往 调试日志';
    await this.renderMessage('🐛 即将打开调试日志页面', actionUrl, actionText);
    this.messageRenderer.showCountdownJump(actionUrl, 3, () => {
      // 用户取消跳转
      console.log('[CommandHandler] 用户取消了调试页面跳转');
    });
  }

  /**
   * 渲染消息并保存历史
   */
  private async renderMessage(content: string, actionUrl?: string, actionText?: string): Promise<void> {
    const messageId = createMessageId();
    await this.messageRenderer.renderMessage(
      content, false, null, null, actionUrl, actionText, undefined, undefined, undefined,
      undefined, undefined, undefined, true, messageId,
    );
    
    const message: any = {
      messageId,
      role: 'assistant',
      content,
    };
    
    // 只有在有值时才添加这些属性
    if (actionUrl) message.actionUrl = actionUrl;
    if (actionText) message.actionText = actionText;
    
    await this.chatHistoryManager.addMessage(message);
  }
}
