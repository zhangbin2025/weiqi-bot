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
      renderMessage: vi.fn(async (..._args: unknown[]) => {}),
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
      abortCurrentResponse: vi.fn(),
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
  it('快速连续选择两个历史会话时，按最后一次点击的会话完成切换', async () => {
    const loadA = deferred<ChatMessage[]>();
    const loadB = deferred<ChatMessage[]>();
    let currentSessionId = 'initial';
    let currentRole = 'chat';
    const loadSession = vi.fn((id: string) => {
      const pending = id === 'a' ? loadA.promise : loadB.promise;
      return pending.then((messages) => {
        currentSessionId = id;
        return messages;
      });
    });
    const messages = {
      a: [{ role: 'assistant', content: 'session A', timestamp: 1 }] as ChatMessage[],
      b: [{ role: 'assistant', content: 'session B', timestamp: 2 }] as ChatMessage[],
    };
    const history = {
      getCurrentSession: () => ({ sessionId: currentSessionId, messages: [] }),
      loadSession,
      resolveAttachmentsForModel: vi.fn(async (_indexes?: readonly number[], sessionId?: string) =>
        sessionId === 'a' ? messages.a : messages.b),
      getCurrentSessionWithTitle: vi.fn(async () => ({
        sessionId: currentSessionId, messages: [], title: currentSessionId,
      })),
      clearSessionTaskBindings: vi.fn(async () => {}),
    };
    const renderer = {
      clearMessages: vi.fn(),
      renderMessage: vi.fn(async () => {}),
    };
    const abortCurrentResponse = vi.fn();
    const abortCurrentResponse = vi.fn();
    const roles = {
      readSessionRole: vi.fn(async (id: string) => id),
      setCurrentRole: vi.fn((role: string) => { currentRole = role; }),
      syncRoleUI: vi.fn(),
      getCurrentRole: () => currentRole,
      writeSessionRole: vi.fn(async () => {}),
    };
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        setItem() {}, getItem() { return null; }, removeItem() {},
      },
    });
    document.body.innerHTML = '<div id="chatContainer"></div>'
      + '<div class="session-card" data-session-id="a"></div>'
      + '<div class="session-card" data-session-id="b"></div>';
    const controller = new ChatSessionController({
      getHistory: () => history as unknown as ChatHistoryManager,
      renderer: renderer as unknown as AssistantRenderer,
      dialog: { close: vi.fn() } as unknown as ChatSessionControllerDeps['dialog'],
      exporter: {} as ChatSessionControllerDeps['exporter'],
      attachments: { renderMessageAttachments: vi.fn() } as unknown as ChatSessionControllerDeps['attachments'],
      roles: roles as unknown as ChatSessionControllerDeps['roles'],
      getKvKit: () => undefined,
      getMemoryBindings: () => undefined,
      toggleMenu: () => {},
      syncReadyState: vi.fn(),
      clearPendingFiles: () => {},
      formatTime: String,
      escapeHtml: (value) => value,
    });
    controller.bindSessionCards();

    document.querySelector<HTMLElement>('[data-session-id="a"]')!.click();
    document.querySelector<HTMLElement>('[data-session-id="b"]')!.click();
    expect(abortCurrentResponse).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(loadSession).toHaveBeenCalledTimes(1));
    expect(loadSession).toHaveBeenNthCalledWith(1, 'a');

    loadA.resolve(messages.a);
    await vi.waitFor(() => expect(loadSession).toHaveBeenCalledTimes(2));
    expect(loadSession).toHaveBeenNthCalledWith(2, 'b');
    loadB.resolve(messages.b);

    await vi.waitFor(() => expect(renderer.renderMessage).toHaveBeenCalledTimes(1));
    expect(currentSessionId).toBe('b');
    expect(currentRole).toBe('b');
    expect(renderer.renderMessage.mock.calls[0]?.[0]).toBe('session B');
  });

  it('附件异步解析期间切换会话，不把旧会话附件挂到新页面', async () => {
    let currentSessionId = 'old';
    let resolve!: (messages: ChatMessage[]) => void;
    const pending = new Promise<ChatMessage[]>((done) => { resolve = done; });
    const history = {
      getCurrentSession: () => ({ sessionId: currentSessionId, messages: [] }),
      getMessages: () => [{ role: 'user', content: 'old', timestamp: 1, attachments: [{ id: 'a' }] }],
      getSessionMessages: vi.fn(async () => [{ role: 'user', content: 'old', timestamp: 1, attachments: [{ id: 'a' }] }]),
      resolveAttachmentsForModel: vi.fn(() => pending),
    };
    const renderMessageAttachments = vi.fn();
    const controller = new ChatSessionController({
      getHistory: () => history as unknown as ChatHistoryManager,
      renderer: {} as AssistantRenderer,
      dialog: {} as ChatSessionControllerDeps['dialog'],
      exporter: {} as ChatSessionControllerDeps['exporter'],
      attachments: { renderMessageAttachments } as unknown as ChatSessionControllerDeps['attachments'],
      roles: {} as ChatSessionControllerDeps['roles'],
      getKvKit: () => undefined,
      getMemoryBindings: () => undefined,
      toggleMenu: () => {},
      syncReadyState: () => {},
      abortCurrentResponse: () => {},
      clearPendingFiles: () => {},
      formatTime: String,
      escapeHtml: (value) => value,
    });
    document.body.innerHTML = '<div id="chatContainer"><div class="message user"></div></div>';
    const rendering = controller.renderLatestUserAttachments(0, 'old');
    currentSessionId = 'new';
    resolve([{ role: 'user', content: 'old', timestamp: 1, attachments: [{ id: 'a', data: 'file' }] } as ChatMessage]);
    await rendering;
    expect(renderMessageAttachments).not.toHaveBeenCalled();
  });

});
