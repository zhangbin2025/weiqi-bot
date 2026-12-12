import type { AssistantRenderer } from '../AssistantRenderer';

export interface ChatPageDeepLinkDeps {
  renderer: AssistantRenderer;
  handleUrlTaskNavigation(rawUrl: string): Promise<void>;
  showPluginPanel(): Promise<void>;
}

/** 处理从其他页面转入对话页的 URL 任务与插件面板深链。 */
export function handleChatPageDeepLinks(deps: ChatPageDeepLinkDeps): void {
  const params = new URLSearchParams(window.location.search);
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

  if (new URLSearchParams(window.location.search).get('panel') === 'plugins') {
    void deps.showPluginPanel();
  }
}
