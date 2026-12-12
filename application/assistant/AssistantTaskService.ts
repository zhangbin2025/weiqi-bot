/**
 * Assistant 后台任务与周期任务编排
 * @module application/assistant/AssistantTaskService
 */
import type { IJumpDecision } from './IJumpDecision';
import type { AssistantMessageService } from './AssistantMessageService';
import type { ChatHistoryManager } from './ChatHistoryManager';
import { ScheduleManager } from '../../domain/schedule';

export class AssistantTaskService {
  constructor(
    private readonly messageService: AssistantMessageService,
    private readonly jumpDecision: IJumpDecision,
    private chatHistoryManager: ChatHistoryManager,
  ) {}

  setChatHistoryManager(chatHistoryManager: ChatHistoryManager): void {
    this.chatHistoryManager = chatHistoryManager;
  }

  private isAppEnvironment(): boolean {
    return typeof navigator !== 'undefined' && navigator.userAgent.includes('WeiqiApp');
  }

  private supportsPeriodicTask(intent: string): boolean {
    return [
      'query_player',
      'analyze_opponent',
      'discover_joseki',
      'generate_decision',
    ].includes(intent);
  }

  async handlePeriodicTask(
    intent: string,
    entities: Record<string, any>,
    config: any,
  ): Promise<void> {
    if (!this.supportsPeriodicTask(intent)) {
      await this.messageService.renderAndStoreMessage(`${config.name}不支持定时任务,只能立即执行`, false);
      return;
    }

    if (!this.isAppEnvironment()) {
      await this.messageService.renderAndStoreMessage('抱歉,定时任务功能仅在 App 中可用', false);
      return;
    }

    try {
      const text = entities['text'] || '';
      const scheduleConfig = ScheduleManager.createConfig(intent, entities, text);

      if (config.path) {
        const params = new URLSearchParams();
        params.set('scheduleId', '__SCHEDULE_ID__');
        for (const param of config.params) {
          if (entities[param]) {
            params.set(param, entities[param]);
          }
        }
        scheduleConfig.pageUrl = `${config.path}?${params.toString()}`;
      }

      const scheduleId = await window.TaskBridge!.addSchedule(scheduleConfig);
      const timeDesc = ScheduleManager.getTimeDescription(scheduleConfig);
      const message = `✅ 已创建定时任务\n\n${timeDesc} 自动${config.name || '执行任务'}\n\n计划 ID: ${scheduleId}\n\n[▶️ 立即执行](schedule-run:${scheduleId})`;

      await this.messageService.renderAndStoreMessage(message, false, { intent, entities });
      console.log('[handlePeriodicTask] Schedule created:', scheduleId, scheduleConfig);
    } catch (error) {
      console.error('[handlePeriodicTask] Failed to create schedule:', error);
      const errorMessage = `❌ 创建定时任务失败\n\n${error instanceof Error ? error.message : '未知错误'}`;
      await this.messageService.renderAndStoreMessage(errorMessage, false);
    }
  }

  async handleBackgroundTask(
    intent: string,
    entities: Record<string, any>,
    config: any,
  ): Promise<void> {
    const jumpUrl = this.jumpDecision.buildJumpUrl(intent, entities, config);
    const pageUrl = jumpUrl.startsWith('http') ? jumpUrl : `http://localhost:8088${jumpUrl.replace('..', '')}`;

    if (!this.isAppEnvironment()) {
      await this.messageService.renderAndStoreMessage('抱歉,后台任务功能仅在 App 中可用', false);
      return;
    }

    try {
      if (!window.TaskBridge) {
        console.log('TaskBridge not found, requesting injection...');
        prompt('injectTaskBridge');
        await new Promise(resolve => setTimeout(resolve, 100));
      }

      if (!window.TaskBridge) {
        throw new Error('TaskBridge 注入失败,请重启 App');
      }

      (window as any).onTaskComplete = (jsonData: string) => {
        try {
          const data = JSON.parse(jsonData);
          this.handleTaskComplete(data);
        } catch (error) {
          console.error('Failed to parse task complete data:', error);
        }
      };

      const result = await window.TaskBridge.submitTask(intent, entities, { pageUrl });
      const taskId = typeof result === 'string' ? result : (result as any).taskId;

      console.info('[AssistantTaskService] 后台任务已提交:', {
        taskId, intent, entities, pageUrl, result,
      });

      console.log('[AssistantTaskService] 查询初始任务状态:', taskId);
      const initialStatus = await window.TaskBridge.getStatus(taskId);
      console.log('[AssistantTaskService] 初始任务状态:', {
        taskId,
        status: initialStatus?.status,
        progress: initialStatus?.progress,
      });

      let responseText = '';
      if (initialStatus && initialStatus.status === 'completed') {
        responseText = '✅ 查询完成';
        if (initialStatus.result?.message) {
          responseText += `\n\n${initialStatus.result.message}`;
        }
        if (initialStatus.result?.detailUrl) {
          const fullUrl = initialStatus.result.detailUrl.startsWith('http')
            ? initialStatus.result.detailUrl
            : `http://localhost:8088${initialStatus.result.detailUrl}`;
          responseText += `\n\n[查看详情](${fullUrl})`;
        }
      } else {
        const actionName = config.name || '正在执行';
        const paramValue = entities['player'] || entities['name'] || Object.values(entities)[0] || '';
        responseText = `正在${actionName}`;
        if (paramValue) responseText += `"${paramValue}"`;
        const progress = initialStatus?.progress || 0;
        responseText += progress > 0 ? `...(进度 ${progress}%)` : '...';
      }

      await this.messageService.renderAndStoreMessage(
        responseText, false, { intent, entities, useTypewriter: true, taskId },
      );

      if (initialStatus && initialStatus.status !== 'completed') {
        // 由页面层统一创建取消按钮，避免应用层直接操作 DOM。
        document.dispatchEvent(new CustomEvent('addCancelButton', {
          detail: { taskId },
          bubbles: true,
        }));
      }

      console.info('后台任务已提交:', taskId);
    } catch (error) {
      const errorText = `提交后台任务失败: ${error instanceof Error ? error.message : '未知错误'}`;
      await this.messageService.renderAndStoreMessage(errorText, false);
      console.error('提交后台任务失败:', error);
    }
  }

  private handleTaskComplete(data: {
    taskId: string;
    title: string;
    message: string;
    detailUrl?: string;
  }): void {
    console.log('Task completed:', data);
    // 结果由 TaskPollingManager 轮询并更新原任务消息，避免重复回复。
    delete (window as any).onTaskComplete;
  }

  async handleQueryTaskProgress(entities: Record<string, any>): Promise<void> {
    const taskId = entities['taskId'];
    if (!taskId) {
      await this.messageService.renderAndStoreMessage('请提供任务 ID', false);
      return;
    }

    try {
      const status = await (window as any).TaskBridge.getStatus(taskId);
      console.log('[handleQueryTaskProgress] 状态返回:', status);

      if (!status) {
        await this.messageService.renderAndStoreMessage(`任务 ${taskId} 不存在或已被删除`, false);
        return;
      }

      let responseText = `任务 ID: ${taskId}\n\n`;
      responseText += `状态: ${this.formatTaskStatus(status.status || 'unknown')}\n`;
      responseText += `进度: ${status.progress || 0}%\n`;
      if (status.progressMessage) responseText += `详情: ${status.progressMessage}\n`;
      if (status.status === 'completed' && status.result) {
        responseText += `\n结果: ${status.result.message}`;
      }
      if (status.status === 'running') {
        responseText += '\n\n提示: 点击任务 ID 可查看进度';
      }

      await this.messageService.renderAndStoreMessage(responseText, false);
      if (status.status === 'running') {
        document.dispatchEvent(new CustomEvent('addCancelButton', {
          detail: { taskId },
          bubbles: true,
        }));
      }
    } catch (error) {
      console.error('[handleQueryTaskProgress] 查询失败:', error);
      const text = `查询任务进度失败: ${error instanceof Error ? error.message : '未知错误'}`;
      await this.messageService.renderAndStoreMessage(text, false);
    }
  }

  async handleCancelTask(entities: Record<string, any>): Promise<void> {
    const taskId = entities['taskId'];
    if (!taskId) {
      await this.messageService.renderAndStoreMessage('请提供任务 ID', false);
      return;
    }

    const success = await (window as any).TaskBridge.cancelTask(taskId);
    await this.messageService.renderAndStoreMessage(
      success ? `任务 ${taskId} 已取消` : '取消任务失败',
      false,
    );
  }

  async updateTaskMessage(taskId: string, newContent: string, taskCompleted?: boolean): Promise<void> {
    await this.chatHistoryManager.updateMessageByTaskId(taskId, newContent, taskCompleted);
  }

  private formatTaskStatus(status: string): string {
    const statusMap: Record<string, string> = {
      pending: '等待中',
      running: '运行中',
      completed: '已完成',
      failed: '失败',
      cancelled: '已取消',
    };
    return statusMap[status] || status;
  }
}
