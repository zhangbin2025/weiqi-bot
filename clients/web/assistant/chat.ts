/**
 * AI 对话页入口
 * @module clients/web/assistant/chat
 *
 * 独立页面，不引入功能页的意图识别、命令体系与 TaskBridge。
 * 模型配置在功能助手完成（凭据同源 localStorage，这里只读）。
 */

import { ChatPage } from '../../../presentation/adapters/web/pages/assistant/ChatPage';
import { resolveProxyUrl, DEFAULT_APP_PROXY_FALLBACK } from '../shared/resolveProxyUrl';
import { installLLMProxy } from '../../../infrastructure/llm/LLMProxyUrl';
import { installTokenUsageRecorder } from '../../../infrastructure/token/installTokenUsageRecorder';

// Token 统计旁路：越早装配越好，覆盖本页初始化期间可能发生的任何 LLM 请求。
// 幂等，ChatPage.init 内再调一次也不会双记。
installTokenUsageRecorder();

const page = new ChatPage();
// 附件按钮先绑定；Chat 初始化也立即启动，不再等待 Android 原生代理配置桥接。
page.bindEarlyUI();
let resolvedProxyUrl: string | undefined;
const fallbackProxyUrl = typeof navigator !== 'undefined' && navigator.userAgent.includes('WeiqiApp')
  ? DEFAULT_APP_PROXY_FALLBACK
  : undefined;

// 代理地址通过 getter 注入：Chat 页面先完成初始化并启用输入框，原生桥接结果
// 到达后再供网页抓取工具使用。LLM 请求仍通过同一个 Promise 等待真实代理地址。
const initialization = page.init({
  proxyUrl: () => resolvedProxyUrl ?? fallbackProxyUrl ?? 'https://api.weiqi.lol',
});

const proxyResolution = resolveProxyUrl();
installLLMProxy(proxyResolution);
void proxyResolution.then((proxyUrl) => {
  resolvedProxyUrl = proxyUrl;
}).catch((error) => {
  console.error('[ChatPage] 代理地址解析失败，将使用默认代理:', error);
});

initialization.catch((error) => {
  console.error('[ChatPage] 初始化失败:', error);
  const banner = document.getElementById('notReady');
  if (banner) {
    banner.style.display = 'block';
    banner.textContent = '对话页初始化失败，请刷新重试或回到功能助手。';
  }
});
