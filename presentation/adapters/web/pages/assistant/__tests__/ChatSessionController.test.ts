import { describe, expect, it, vi } from 'vitest';
import type { ChatHistoryManager, ChatMessage } from '../../../../../application/assistant/ChatHistoryManager';
import type { AssistantRenderer } from '../AssistantRenderer';
import type { ChatSessionControllerDeps } from '../chat-page/ChatSessionController';
import { ChatSessionController } from '../chat-page/ChatSessionController';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('ChatSessionController 异步恢复', () => {
  it('较早会话的附件解析晚完成时，不覆盖较新的会话视图', async () => {
    const oldLoad = deferred<ChatMessage[]>();
    const newLoad = deferred<ChatMessage[]>();
    let currentSessionId = 'old';
    const history = {
      getCurrentSession: () => ({ sessionId: currentSessionId, messages: [] }),
      resolveAttachmentsForModel: vi.fn((_indexes?: readonly number[], sessionId?: string) =>
        sessionId === 'old' ? oldLoad.promise : newLoad.promise),
      getCurrentSessionWithTitle: vi.fn(async () => ({
        sessionId: currentSessionId, messages: [], title: currentSessionId,
      })),
    };
    const renderer = {
      clearMessages: vi.fn(),
      renderMessage: vi.fn(async () => {}),
    };
    const controller = new ChatSessionController({
      getHistory: () => history as unknown as ChatHistoryManager,
      renderer: renderer as unknown as AssistantRenderer,
      dialog: {} as ChatSessionControllerDeps['dialog'],
      exporter: {} as ChatSessionControllerDeps['exporter'],
      attachments: { renderMessageAttachments: vi.fn() } as unknown as ChatSessionControllerDeps['attachments'],
      roles: {} as ChatSessionControllerDeps['roles'],
      getKvKit: () => undefined,
      getMemoryBindings: () => undefined,
      toggleMenu: () => {},
      syncReadyState: () => {},
      clearPendingFiles: () => {},
      formatTime: String,
      escapeHtml: (value) => value,
    });

    const oldRender = controller.renderSession([], 'old');
    currentSessionId = 'new';
    const newRender = controller.renderSession([], 'new');

    newLoad.resolve([{ role: 'assistant', content: 'new session', timestamp: 2 }]);
    await newRender;
    oldLoad.resolve([{ role: 'assistant', content: 'old session', timestamp: 1 }]);
    await oldRender;

    expect(history.resolveAttachmentsForModel).toHaveBeenNthCalledWith(1, undefined, 'old');
    expect(history.resolveAttachmentsForModel).toHaveBeenNthCalledWith(2, undefined, 'new');
    expect(renderer.clearMessages).toHaveBeenCalledTimes(1);
    expect(renderer.renderMessage).toHaveBeenCalledTimes(1);
    expect(renderer.renderMessage.mock.calls[0]?.[0]).toBe('new session');
  });
});
