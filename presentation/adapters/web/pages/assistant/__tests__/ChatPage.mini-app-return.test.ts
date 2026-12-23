import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleChatPageDeepLinks } from '../chat-page/ChatPageDeepLinkHandler';

beforeEach(() => {
  window.history.replaceState({}, '', '/assistant/chat.html');
});

describe('ChatPage mini-app return deep link', () => {
  it('restores the mini-app management panel and consumes the one-time marker', () => {
    window.history.replaceState({ preserved: true }, '', '/assistant/chat.html?panel=mini-apps&mini-app-tab=online&mini-app-id=go-learning');
    const showMiniAppPanel = vi.fn().mockResolvedValue(undefined);

    handleChatPageDeepLinks({
      renderer: { renderMessage: vi.fn() } as never,
      handleUrlTaskNavigation: vi.fn().mockResolvedValue(undefined),
      showPluginPanel: vi.fn().mockResolvedValue(undefined),
      showMiniAppPanel,
    });

    expect(showMiniAppPanel).toHaveBeenCalledWith('online', 'go-learning');
    expect(showMiniAppPanel).toHaveBeenCalledOnce();
    expect(window.location.search).toBe('');
    expect(window.history.state).toEqual({ preserved: true });
  });

  it('consumes a mini-app handoff and opens its dedicated chat session', async () => {
    window.history.replaceState({ preserved: true }, '', '/assistant/chat.html?draftKey=miniapp.test-handoff');
    const openHandoff = vi.fn().mockResolvedValue(undefined);

    handleChatPageDeepLinks({
      renderer: { renderMessage: vi.fn() } as never,
      handleUrlTaskNavigation: vi.fn().mockResolvedValue(undefined),
      showPluginPanel: vi.fn().mockResolvedValue(undefined),
      showMiniAppPanel: vi.fn().mockResolvedValue(undefined),
      openHandoff,
    });
    await Promise.resolve();

    expect(openHandoff).toHaveBeenCalledWith('miniapp.test-handoff');
    expect(window.location.search).toBe('');
    expect(window.history.state).toEqual({ preserved: true });
  });

  it('keeps the existing plugin panel deep link behavior', () => {
    window.history.replaceState({}, '', '/assistant/chat.html?panel=plugins');
    const showPluginPanel = vi.fn().mockResolvedValue(undefined);
    const showMiniAppPanel = vi.fn().mockResolvedValue(undefined);

    handleChatPageDeepLinks({
      renderer: { renderMessage: vi.fn() } as never,
      handleUrlTaskNavigation: vi.fn().mockResolvedValue(undefined),
      showPluginPanel,
      showMiniAppPanel,
    });

    expect(showPluginPanel).toHaveBeenCalledOnce();
    expect(showMiniAppPanel).not.toHaveBeenCalled();
  });
});
