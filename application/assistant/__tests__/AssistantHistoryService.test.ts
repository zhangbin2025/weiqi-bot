import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AssistantHistoryService } from '../AssistantHistoryService';
import type { ChatHistoryManager } from '../ChatHistoryManager';
import type { IMessageRenderer } from '../IMessageRenderer';
import type { AssistantMessageService } from '../AssistantMessageService';
import type { IExportService } from '../../../services/export';

describe('AssistantHistoryService', () => {
  let history: {
    createSession: ReturnType<typeof vi.fn>;
    getAllSessions: ReturnType<typeof vi.fn>;
    clearAll: ReturnType<typeof vi.fn>;
    loadSession: ReturnType<typeof vi.fn>;
    setCurrentSessionId?: ReturnType<typeof vi.fn>;
  };
  let renderer: { clearMessages: ReturnType<typeof vi.fn> };
  let messages: { renderTransientMessage: ReturnType<typeof vi.fn> };
  let exporter: { exportHistory: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    history = {
      createSession: vi.fn().mockResolvedValue(undefined),
      getAllSessions: vi.fn().mockResolvedValue([]),
      clearAll: vi.fn().mockResolvedValue(undefined),
      loadSession: vi.fn().mockResolvedValue([]),
    };
    renderer = { clearMessages: vi.fn() };
    messages = { renderTransientMessage: vi.fn().mockResolvedValue(undefined) };
    exporter = { exportHistory: vi.fn().mockResolvedValue({ success: true }) };
  });

  function createService() {
    return new AssistantHistoryService(
      history as unknown as ChatHistoryManager,
      renderer as unknown as IMessageRenderer,
      messages as unknown as AssistantMessageService,
      exporter as unknown as IExportService,
    );
  }

  it('新建会话使用原有默认标题', async () => {
    await createService().newSession();
    expect(history.createSession).toHaveBeenCalledWith('新对话');
  });

  it('查询历史只读取会话并记录数量', async () => {
    history.getAllSessions.mockResolvedValue([{ sessionId: 's1' }, { sessionId: 's2' }]);
    await createService().showHistory();
    expect(history.getAllSessions).toHaveBeenCalledOnce();
  });

  it('清空历史后清空消息视图', async () => {
    await createService().clearAllHistory();
    expect(history.clearAll).toHaveBeenCalledOnce();
    expect(renderer.clearMessages).toHaveBeenCalledOnce();
  });

  it('无历史时显示提示，不触发导出', async () => {
    await createService().exportHistory();
    expect(messages.renderTransientMessage).toHaveBeenCalledWith('暂无历史记录可导出');
    expect(exporter.exportHistory).not.toHaveBeenCalled();
  });

  it('导出所有会话的消息并反馈结果', async () => {
    history.getAllSessions.mockResolvedValue([{
      sessionId: 's1',
      data: { title: '对局复盘', createdAt: 1000, updatedAt: 2000 },
    }]);
    history.loadSession.mockResolvedValue([{ role: 'user', content: '复盘' }]);

    await createService().exportHistory();

    expect(exporter.exportHistory).toHaveBeenCalledWith([
      expect.objectContaining({
        sessionId: 's1',
        title: '对局复盘',
        createdAt: new Date(1000).toISOString(),
        updatedAt: new Date(2000).toISOString(),
        messages: [{ role: 'user', content: '复盘' }],
      }),
    ], expect.stringMatching(/^weiqi-chat-history-\d{4}-\d{2}-\d{2}\.json$/));
    expect(messages.renderTransientMessage).toHaveBeenCalledWith('已导出 1 个会话记录');
  });

  it('导出失败时显示错误且不报告成功', async () => {
    history.getAllSessions.mockResolvedValue([{
      sessionId: 's1',
      data: { title: '对局复盘', createdAt: 1000, updatedAt: 2000 },
    }]);
    history.loadSession.mockResolvedValue([]);
    exporter.exportHistory.mockResolvedValue({ success: false, error: 'permission denied' });

    await createService().exportHistory();

    expect(messages.renderTransientMessage).toHaveBeenCalledWith('导出失败: permission denied');
    expect(messages.renderTransientMessage).not.toHaveBeenCalledWith('已导出 1 个会话记录');
  });
});
