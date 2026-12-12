import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssistantTaskService } from '../AssistantTaskService';
import type { AssistantMessageService } from '../AssistantMessageService';
import type { IJumpDecision } from '../IJumpDecision';
import type { ChatHistoryManager } from '../ChatHistoryManager';

function makeMessageService() {
  return {
    renderAndStoreMessage: vi.fn().mockResolvedValue(undefined),
  } as unknown as AssistantMessageService & {
    renderAndStoreMessage: ReturnType<typeof vi.fn>;
  };
}

function makeHistory() {
  return {
    updateMessageByTaskId: vi.fn().mockResolvedValue(undefined),
  } as unknown as ChatHistoryManager & {
    updateMessageByTaskId: ReturnType<typeof vi.fn>;
  };
}

function makeJumpDecision() {
  return {
    buildJumpUrl: vi.fn().mockReturnValue('/player/index.html?id=1'),
  } as unknown as IJumpDecision & {
    buildJumpUrl: ReturnType<typeof vi.fn>;
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AssistantTaskService', () => {
  it('缺少任务 ID 时提示用户，不访问 TaskBridge', async () => {
    const messages = makeMessageService();
    const service = new AssistantTaskService(messages, makeJumpDecision(), makeHistory());
    const getStatus = vi.fn();
    vi.stubGlobal('window', { TaskBridge: { getStatus } });

    await service.handleQueryTaskProgress({});

    expect(messages.renderAndStoreMessage).toHaveBeenCalledWith('请提供任务 ID', false);
    expect(getStatus).not.toHaveBeenCalled();
  });

  it('查询运行中任务后显示状态，并通知页面层添加取消按钮', async () => {
    const messages = makeMessageService();
    const service = new AssistantTaskService(messages, makeJumpDecision(), makeHistory());
    const dispatchEvent = vi.fn();
    vi.stubGlobal('document', { dispatchEvent });
    vi.stubGlobal('window', {
      TaskBridge: {
        getStatus: vi.fn().mockResolvedValue({
          status: 'running',
          progress: 35,
          progressMessage: '正在分析',
        }),
      },
    });

    await service.handleQueryTaskProgress({ taskId: 'task-1' });

    expect(messages.renderAndStoreMessage).toHaveBeenCalledWith(
      expect.stringContaining('状态: 运行中'),
      false,
    );
    expect(dispatchEvent).toHaveBeenCalledOnce();
    expect(dispatchEvent.mock.calls[0]![0]).toMatchObject({
      type: 'addCancelButton',
      detail: { taskId: 'task-1' },
    });
  });

  it('取消任务后根据桥接结果反馈，并将历史消息更新委托给历史管理器', async () => {
    const messages = makeMessageService();
    const history = makeHistory();
    const service = new AssistantTaskService(messages, makeJumpDecision(), history);
    const cancelTask = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('window', { TaskBridge: { cancelTask } });

    await service.handleCancelTask({ taskId: 'task-2' });
    await service.updateTaskMessage('task-2', '任务完成', true);

    expect(cancelTask).toHaveBeenCalledWith('task-2');
    expect(messages.renderAndStoreMessage).toHaveBeenCalledWith('任务 task-2 已取消', false);
    expect(history.updateMessageByTaskId).toHaveBeenCalledWith('task-2', '任务完成', true);
  });

  it('提交后台任务后保存 taskId，并由页面层添加取消按钮', async () => {
    const messages = makeMessageService();
    const jumpDecision = makeJumpDecision();
    const service = new AssistantTaskService(messages, jumpDecision, makeHistory());
    const dispatchEvent = vi.fn();
    const submitTask = vi.fn().mockResolvedValue('task-3');
    const getStatus = vi.fn().mockResolvedValue({ status: 'running', progress: 20 });
    vi.stubGlobal('navigator', { userAgent: 'WeiqiApp' });
    vi.stubGlobal('document', { dispatchEvent });
    vi.stubGlobal('window', {
      TaskBridge: { submitTask, getStatus },
    });

    await service.handleBackgroundTask('query_player', { player: '柯洁' }, {
      name: '查询棋手',
    });

    expect(submitTask).toHaveBeenCalledWith(
      'query_player',
      { player: '柯洁' },
      { pageUrl: 'http://localhost:8088/player/index.html?id=1' },
    );
    expect(messages.renderAndStoreMessage).toHaveBeenCalledWith(
      '正在查询棋手"柯洁"...(进度 20%)',
      false,
      expect.objectContaining({ taskId: 'task-3', intent: 'query_player' }),
    );
    expect(dispatchEvent).toHaveBeenCalledOnce();
  });
});
