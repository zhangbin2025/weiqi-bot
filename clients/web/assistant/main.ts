/**
 * 客户端入口
 * @module clients/web/assistant/main
 */

import { AssistantPage } from '../../../presentation/adapters/web/pages/assistant';
import { WebBootstrap } from '../shared/Bootstrap';
import { createGameDeps } from '../shared/deps/game';
import { FetcherApp } from '../../../application/fetcher';
import { ExportService } from '../../../services/export/ExportService';
import { WebFileExporter } from '../../../infrastructure/utils/export/WebFileExporter';
import { loadLLMConfig, isCredentialUsable } from '../../../infrastructure/llm/LLMCredentialStore';
import '../../../domain/task/TaskBridge'; // 确保 TaskBridge 初始化代码被执行
import { resolveProxyUrl } from '../shared/resolveProxyUrl';
import { installLLMProxy } from '../../../infrastructure/llm/LLMProxyUrl';
import { installTokenUsageRecorder } from '../../../infrastructure/token/installTokenUsageRecorder';

// Token 统计旁路：功能助手页的 LLM 请求（意图识别等）也要计入「全部请求」，
// 与对话页共用同一个幂等注册器，不会双记。
installTokenUsageRecorder();

// 登记代理 Promise（不 await）：LLM 请求侧 await 它，页面初始化不等它，
// App 桥接再慢也不拖 UI，且第一次请求不会先于注入发出。功能助手页的
// 意图识别已固定走本地流程，这里保留登记以备页面内其它 LLM 能力使用。
installLLMProxy(resolveProxyUrl());

// 初始化页面。Fetcher 依赖按需创建，普通 Assistant 启动不增加网络/数据库初始化成本。
const page = new AssistantPage();
let fetcherAppPromise: Promise<FetcherApp> | undefined;
const getFetcherApp = async (): Promise<FetcherApp> => {
  if (!fetcherAppPromise) {
    fetcherAppPromise = (async () => {
      // WebBootstrap 需要一个容器；使用临时节点，避免清空 Assistant 页面 DOM。
      const bootstrapRoot = document.createElement('div');
      bootstrapRoot.id = 'assistant-fetcher-bootstrap-root';
      bootstrapRoot.style.display = 'none';
      document.body.appendChild(bootstrapRoot);
      try {
        const ctx = await WebBootstrap.init({ containerId: bootstrapRoot.id });
        const { gameService } = await createGameDeps(ctx);
        return new FetcherApp(
          gameService,
          new ExportService(new WebFileExporter()),
          ctx.favoriteService,
          undefined,
          ctx.network,
        );
      } finally {
        bootstrapRoot.remove();
      }
    })();
  }
  return fetcherAppPromise;
};

page.setIncomingUrlHandler(async (url) => {
  const fetcherApp = await getFetcherApp();
  const classification = fetcherApp.classifyUrl(url);
  if (classification === 'supported') {
    const target = new URL('../fetcher/index.html', window.location.href);
    target.searchParams.set('auto', 'true');
    target.searchParams.set('url', url);
    window.location.href = target.toString();
    return 'fetcher';
  }

  if (classification === 'unavailable') return 'unsupported';

  const llmConfig = await loadLLMConfig();
  if (llmConfig?.model && isCredentialUsable()) {
    const target = new URL('./chat.html', window.location.href);
    target.searchParams.set('url', url);
    window.location.href = target.toString();
    return 'chat';
  }
  return 'unavailable';
});

page.init().catch(console.error);
