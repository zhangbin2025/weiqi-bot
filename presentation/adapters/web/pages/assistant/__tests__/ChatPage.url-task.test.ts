import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatPage } from '../ChatPage';
import { ChatConversationController } from '../chat-page/ChatConversationController';
import { ROLE_STORAGE_KEY } from '@application/chat/ChatRole';

function makePage() {
  const page = Object.create(ChatPage.prototype) as ChatPage & Record<string, any>;
  page['currentRole'] = 'dev';
  const renderer = { renderMessage: vi.fn().mockResolvedValue(undefined) };
  const dialog = { show: vi.fn().mockResolvedValue(null) };
  const history = {
    getCurrentSession: () => ({ sessionId: 's1', messages: [] }),
    getMessages: () => [],
  };
  const useCase = {
    send: vi.fn().mockResolvedValue(undefined),
    refineSessionTitle: vi.fn().mockResolvedValue(null),
  };
  const sessions = {
    newSession: vi.fn().mockResolvedValue(undefined),
    renderLatestUserAttachments: vi.fn().mockResolvedValue(undefined),
    renderTaskPlanActions: vi.fn().mockResolvedValue(undefined),
    updateTitle: vi.fn().mockResolvedValue(undefined),
  };
  const attachments = { autoResize: vi.fn(), renderAttachPreview: vi.fn() };
  page['renderer'] = renderer;
  page['sessions'] = sessions;
  page['attachments'] = attachments;
  page['handleSend'] = vi.fn().mockResolvedValue(undefined);
  page['conversation'] = new ChatConversationController({
    renderer: renderer as never,
    dialog: dialog as never,
    getHistory: () => history as never,
    getUseCase: () => useCase as never,
    getPendingFiles: () => [],
    clearPendingFiles: vi.fn(),
    getActiveResponseController: () => null,
    setActiveResponseController: vi.fn(),
    setCurrentRole: (role) => { page['currentRole'] = role; },
    syncReadyState: vi.fn(),
    hasPlugin: () => false,
    refreshPluginPanel: vi.fn().mockResolvedValue(undefined),
    attachments: attachments as never,
    sessions: sessions as never,
  });
  return { page, renderer, sessions, useCase };
}

beforeEach(() => {
  document.body.innerHTML = '<textarea id="userInput"></textarea>';
  localStorage.clear();
  localStorage.setItem(ROLE_STORAGE_KEY, 'dev');
});

describe('ChatPage URL task deep link', () => {
  it('creates a fresh chat-role session and submits the original URL to the LLM', async () => {
    const { page, sessions, useCase } = makePage();
    const url = 'https://example.org/game?id=123&view=full';

    await page['conversation'].handleUrlTaskNavigation(url);

    const input = document.getElementById('userInput') as HTMLTextAreaElement;
    expect(page['currentRole']).toBe('chat');
    expect(sessions.newSession).toHaveBeenCalledOnce();
    // Pass the URL as-is; do not assume this is a game-download request.
    expect(input.value).toBe('');
    expect(useCase.send).toHaveBeenCalledWith(url, expect.objectContaining({ pdfMode: 'text' }));
    // 本次会话固定为 chat，但不覆盖用户下次新建会话时的默认角色偏好。
    expect(localStorage.getItem(ROLE_STORAGE_KEY)).toBe('dev');
  });

  it('rejects non-http URLs without creating a session or sending a request', async () => {
    const { page, sessions, useCase, renderer } = makePage();

    await page['conversation'].handleUrlTaskNavigation('javascript:alert(1)');

    expect(sessions.newSession).not.toHaveBeenCalled();
    expect(useCase.send).not.toHaveBeenCalled();
    expect(renderer.renderMessage).toHaveBeenCalledWith(
      '目前只支持读取 http / https 网页链接。',
      false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false,
    );
  });
});
