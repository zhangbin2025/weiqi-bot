import { getKvKit } from '../../../application/skill/kv/KvKit';
import { MiniAppStore } from '../../../application/mini-app/MiniAppStore';
import { MiniAppPage } from '../../../presentation/adapters/web/pages/mini-app/MiniAppPage';
import { initializeChatPageNetwork } from '../../../presentation/adapters/web/pages/assistant/chat-page/ChatPageNetworkInitializer';
import { installLLMProxy } from '../../../infrastructure/llm/LLMProxyUrl';
import { installTokenUsageRecorder } from '../../../infrastructure/token/installTokenUsageRecorder';
import { resolveProxyUrl } from '../shared/resolveProxyUrl';

const root = document.getElementById('app');
if (!root) throw new Error('Mini App 页面根节点不存在');

function showStartupError(error: unknown): void {
  root.textContent = error instanceof Error ? error.message : String(error);
  root.className = 'mini-app-error';
}

try {
  installTokenUsageRecorder();

  // 代理解析只影响 LLM 请求，不应阻塞小程序页面本身启动。
  // 原生 App 的 config:get 桥接可能异步等待；页面先渲染，LLM 首次调用再等待同一个 Promise。
  installLLMProxy(resolveProxyUrl());

  const { gateway } = initializeChatPageNetwork(undefined, undefined);
  const kv = getKvKit();
  const page = new MiniAppPage(root, new MiniAppStore(kv.service), gateway, kv.service);
  void page.init().catch(showStartupError);
} catch (error) {
  showStartupError(error);
}
