import type { AssistantRenderer } from '../AssistantRenderer';

export interface ChatPageDeepLinkDeps {
  renderer: AssistantRenderer;
  handleUrlTaskNavigation(rawUrl: string): Promise<void>;
  showPluginPanel(): Promise<void>;
  showMiniAppPanel(tab: 'local' | 'online', focusAppId?: string): Promise<void>;
  openHandoff?(draftKey: string): Promise<void>;
}

/** 处理从其他页面转入对话页的 URL 任务与插件面板深链。 */
export function handleChatPageDeepLinks(deps: ChatPageDeepLinkDeps): void {
  const params = new URLSearchParams(window.location.search);
  const draftKey = params.get('draftKey');
  if (draftKey) {
    params.delete('draftKey');
    const query = params.toString();
    const cleanHref = window.location.pathname + (query ? `?${query}` : '') + window.location.hash;
    window.history.replaceState(window.history.state, '', cleanHref);
    if (deps.openHandoff) {
      void deps.openHandoff(draftKey).catch(async (error) => {
        console.error('[ChatPage] 外部上下文交接失败:', error);
        await deps.renderer.renderMessage(
          `无法打开分析会话：${error instanceof Error ? error.message : String(error)}`,
          false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false,
        );
      });
    }
  }

  const urlTask = params.get('url');
  if (urlTask) {
    params.delete('url');
    const query = params.toString();
    const cleanHref = window.location.pathname
      + (query ? `?${query}` : '')
      + window.location.hash;
    window.history.replaceState(window.history.state, '', cleanHref);
    void deps.handleUrlTaskNavigation(urlTask).catch(async (error) => {
      console.error('[ChatPage] URL 读取任务启动失败:', error);
      await deps.renderer.renderMessage(
        `无法启动 URL 读取任务：${error instanceof Error ? error.message : String(error)}`,
        false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false,
      );
    });
  }

  const panel = new URLSearchParams(window.location.search).get('panel');
  if (panel === 'plugins') {
    void deps.showPluginPanel();
  } else if (panel === 'mini-apps') {
    // 返回小程序运行页时消费一次标记，避免后续刷新反复弹出管理面板。
    const next = new URL(window.location.href);
    const tab = next.searchParams.get('mini-app-tab') === 'online' ? 'online' : 'local';
    const focusAppId = next.searchParams.get('mini-app-id') || undefined;
    next.searchParams.delete('panel');
    next.searchParams.delete('mini-app-tab');
    next.searchParams.delete('mini-app-id');
    window.history.replaceState(window.history.state, '', next.href);
    void deps.showMiniAppPanel(tab, focusAppId);
  }
}
