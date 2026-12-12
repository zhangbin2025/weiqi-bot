/**
 * Assistant 会话与历史管理
 * @module application/assistant/AssistantHistoryService
 */
import type { IMessageRenderer } from './IMessageRenderer';
import type { ChatHistoryManager } from './ChatHistoryManager';
import type { IExportService } from '../../services/export';
import type { AssistantMessageService } from './AssistantMessageService';

export class AssistantHistoryService {
  constructor(
    private chatHistoryManager: ChatHistoryManager,
    private readonly messageRenderer: IMessageRenderer,
    private readonly messageService: AssistantMessageService,
    private readonly exportService?: IExportService,
  ) {}

  setChatHistoryManager(chatHistoryManager: ChatHistoryManager): void {
    this.chatHistoryManager = chatHistoryManager;
  }

  async newSession(): Promise<void> {
    await this.chatHistoryManager.createSession('新对话');
    console.info('已创建新会话');
  }

  async showHistory(): Promise<void> {
    const sessions = await this.chatHistoryManager.getAllSessions();
    console.info(`共有 ${sessions.length} 个历史会话`);
    // TODO: 通过渲染器显示会话列表
  }

  async clearAllHistory(): Promise<void> {
    await this.chatHistoryManager.clearAll();
    this.messageRenderer.clearMessages();
    console.info('已清空所有聊天历史');
  }

  async exportHistory(): Promise<void> {
    try {
      const sessions = await this.chatHistoryManager.getAllSessions();
      if (sessions.length === 0) {
        await this.messageService.renderTransientMessage('暂无历史记录可导出');
        return;
      }

      const exportData = [];
      for (const session of sessions) {
        const messages = await this.chatHistoryManager.loadSession(session.sessionId);
        exportData.push({
          sessionId: session.sessionId,
          title: session.data.title,
          createdAt: new Date(session.data.createdAt).toISOString(),
          updatedAt: new Date(session.data.updatedAt).toISOString(),
          messages: messages || [],
        });
      }

      const filename = `weiqi-chat-history-${new Date().toISOString().slice(0, 10)}.json`;
      if (this.exportService) {
        const result = await this.exportService.exportHistory(exportData, filename);
        if (!result.success) {
          await this.messageService.renderTransientMessage(`导出失败: ${result.error}`);
          return;
        }
      } else {
        const { WebFileExporter } = await import('../../infrastructure/utils/export/WebFileExporter');
        const exporter = new WebFileExporter();
        const json = JSON.stringify(exportData, null, 2);
        const result = await exporter.exportText(json, filename, { mimeType: 'application/json' });
        if (!result.success) {
          await this.messageService.renderTransientMessage(`导出失败: ${result.error}`);
          return;
        }
      }
      await this.messageService.renderTransientMessage(`已导出 ${sessions.length} 个会话记录`);
      console.info('已导出聊天历史');
    } catch (error) {
      console.error('导出历史记录失败:', error as Error);
      await this.messageService.renderTransientMessage('导出历史记录失败,请稍后重试');
    }
  }
}
