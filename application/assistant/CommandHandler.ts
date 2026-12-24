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
import { DEFAULT_REMOTE_BASE } from '../../infrastructure/network/core/ServerConfig';
import { isLLMCommand, handleLLMCommand } from './LLMCommand';
import { isProxyCommand, handleProxyCommand } from './ProxyCommand';
import { createMessageId } from './MessageId';
import { StorageCommandHandler } from './StorageCommandHandler';
import { TaskCommandHandler } from './TaskCommandHandler';
import { GeneralCommandHandler } from './GeneralCommandHandler';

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
  openProxyConfigureDialog?: (() => void) | undefined;
  openProxyStatusDialog?: (() => void) | undefined;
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
  private readonly storageCommandHandler: StorageCommandHandler;
  private readonly taskCommandHandler: TaskCommandHandler;
  private readonly generalCommandHandler: GeneralCommandHandler;
  private openLLMConfigureDialog: (() => void) | undefined;
  private openProxyConfigureDialog: (() => void) | undefined;
  private openProxyStatusDialog: (() => void) | undefined;

  constructor(config: CommandHandlerConfig) {
    this.messageRenderer = config.messageRenderer;
    this.chatHistoryManager = config.chatHistoryManager;
    this.storageCommandHandler = new StorageCommandHandler(
      (content) => this.renderMessage(content),
      config.storageService,
      config.storageBrowserService,
      config.dialog,
    );
    this.taskCommandHandler = new TaskCommandHandler(
      (content) => this.renderMessage(content),
      config.managementService,
    );
    this.generalCommandHandler = new GeneralCommandHandler(
      (content, actionUrl, actionText) => this.renderMessage(content, actionUrl, actionText),
      config.managementService,
      config.performanceBrowserService,
      config.remoteBase ?? DEFAULT_REMOTE_BASE,
      (url, seconds, onCancel) => this.messageRenderer.showCountdownJump(url, seconds, onCancel),
    );
    this.openLLMConfigureDialog = config.openLLMConfigureDialog;
    this.openProxyConfigureDialog = config.openProxyConfigureDialog;
    this.openProxyStatusDialog = config.openProxyStatusDialog;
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
        openConfigureDialog: this.openProxyConfigureDialog,
        openStatusDialog: this.openProxyStatusDialog,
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
        await this.generalCommandHandler.handleVersion(args);
        break;
      case '/task':
        await this.taskCommandHandler.handleTaskList();
        break;
      case '/schedule':
        await this.taskCommandHandler.handleScheduleList(args.join(' '));
        break;
      case '/store':
        await this.storageCommandHandler.handleStore(args.join(' '));
        break;
      case '/perf':
        await this.generalCommandHandler.handlePerf();
        break;
      case '/debug':
        await this.generalCommandHandler.handleDebug();
        break;
      case '/remote':
        await this.generalCommandHandler.handleRemote();
        break;
      case '/help':
        await this.generalCommandHandler.handleCommandHelp();
        break;
      default:
        await this.renderMessage(`❌ 未知命令: ${mainCmd}\n\n输入 /help 查看可用命令`);
    }

    return true;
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
