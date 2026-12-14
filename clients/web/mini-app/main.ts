import { getKvKit } from '../../../application/skill/kv/KvKit';
import { MiniAppStore } from '../../../application/mini-app/MiniAppStore';
import { MiniAppPage } from '../../../presentation/adapters/web/pages/mini-app/MiniAppPage';
import { initializeChatPageNetwork } from '../../../presentation/adapters/web/pages/assistant/chat-page/ChatPageNetworkInitializer';
import { installLLMProxy } from '../../../infrastructure/llm/LLMProxyUrl';
import { installTokenUsageRecorder } from '../../../infrastructure/token/installTokenUsageRecorder';
import { resolveProxyUrl } from '../shared/resolveProxyUrl';

installTokenUsageRecorder();
const root = document.getElementById('app');
if (!root) throw new Error('Mini App 页面根节点不存在');

const proxyResolution = resolveProxyUrl();
installLLMProxy(proxyResolution);
proxyResolution.then((proxyUrl) => {
  const { gateway } = initializeChatPageNetwork(undefined, proxyUrl);
  const kv = getKvKit();
  const page = new MiniAppPage(root, new MiniAppStore(kv.service), gateway, kv.service);
  return page.init();
}).catch((error: unknown) => {
  root.textContent = error instanceof Error ? error.message : String(error);
  root.className = 'mini-app-error';
});
