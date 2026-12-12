import { describe, expect, it, vi } from 'vitest';
import { AssistantMessageService } from '../AssistantMessageService';
import type { IMessageRenderer } from '../IMessageRenderer';
import type { ChatHistoryManager } from '../ChatHistoryManager';

function makeRenderer() {
  return {
    renderMessage: vi.fn().mockResolvedValue(undefined),
  } as unknown as IMessageRenderer & { renderMessage: ReturnType<typeof vi.fn> };
}

function makeHistory() {
  return {
    addMessage: vi.fn().mockResolvedValue(undefined),
  } as unknown as ChatHistoryManager & { addMessage: ReturnType<typeof vi.fn> };
}

describe('AssistantMessageService', () => {
  it('渲染正式消息时，DOM 与历史记录共用 messageId', async () => {
    const renderer = makeRenderer();
    const history = makeHistory();
    const service = new AssistantMessageService(renderer, history);

    await service.renderAndStoreMessage('查询棋手', true, {
      intent: 'query_player',
      entities: { player: '柯洁' },
      taskId: 'task-1',
    });

    const renderArgs = renderer.renderMessage.mock.calls[0]!;
    const storedMessage = history.addMessage.mock.calls[0]![0];

    expect(renderArgs[0]).toBe('查询棋手');
    expect(renderArgs[1]).toBe(true);
    expect(renderArgs[13]).toBeTruthy();
    expect(storedMessage).toMatchObject({
      messageId: renderArgs[13],
      role: 'user',
      content: '查询棋手',
      intent: 'query_player',
      entities: { player: '柯洁' },
      taskId: 'task-1',
    });
  });

  it('渲染临时提示时，不写入历史且关闭删除操作', async () => {
    const renderer = makeRenderer();
    const history = makeHistory();
    const service = new AssistantMessageService(renderer, history);

    await service.renderTransientMessage('暂无历史记录可导出');

    expect(renderer.renderMessage).toHaveBeenCalledOnce();
    expect(renderer.renderMessage.mock.calls[0]![0]).toBe('暂无历史记录可导出');
    expect(renderer.renderMessage.mock.calls[0]![12]).toBe(false);
    expect(history.addMessage).not.toHaveBeenCalled();
  });

  it('支持延迟替换 ChatHistoryManager', async () => {
    const renderer = makeRenderer();
    const initialHistory = makeHistory();
    const replacementHistory = makeHistory();
    const service = new AssistantMessageService(renderer, initialHistory);

    service.setChatHistoryManager(replacementHistory);
    await service.renderAndStoreMessage('已切换会话', false);

    expect(initialHistory.addMessage).not.toHaveBeenCalled();
    expect(replacementHistory.addMessage).toHaveBeenCalledOnce();
  });
});
