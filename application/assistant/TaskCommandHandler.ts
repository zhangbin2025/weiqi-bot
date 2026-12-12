/**
 * 任务与定时计划命令处理器
 * @module application/assistant/TaskCommandHandler
 */

import type { IManagementService } from '../../services/management/IManagementService';

export class TaskCommandHandler {
  constructor(
    private readonly renderMessage: (content: string) => Promise<void>,
    private readonly managementService: IManagementService,
  ) {}

  /**
   * 显示后台任务列表
   */
  async handleTaskList(): Promise<void> {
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
  async handleScheduleList(action?: string): Promise<void> {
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
}
