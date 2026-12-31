import type { IModelGateway } from '../../../../../../application/model/IModelGateway';
import { OpenAIModelGateway } from '../../../../../../infrastructure/llm/OpenAIModelGateway';
import { loadLLMConfig, DEFAULT_LLM_TIMEOUT_MS } from '../../../../../../infrastructure/llm/LLMCredentialStore';
import { loadActiveWebProxyOverride } from '../../../../../../infrastructure/config/WebProxyOverride';
import { AppSnifferProvider } from '../../../../../../infrastructure/network/adapters/app/AppSnifferProvider';
import {
  createBrowserCapturePrimitives,
  type BrowserCaptureDeps,
} from '../../../../../../application/chat/BrowserCapture';

export interface ChatPageNetworkRuntime {
  gateway: IModelGateway;
  webTools: {
    readonly proxyUrl: string;
    timeoutMs: number;
  };
  captureDeps: BrowserCaptureDeps | undefined;
  capturePrimitives: ReturnType<typeof createBrowserCapturePrimitives>;
}

/** 组装对话页的网络工具与通用内容采集能力。 */
export function initializeChatPageNetwork(
  gatewayOverride: IModelGateway | undefined,
  injectedProxyUrl: string | undefined,
): ChatPageNetworkRuntime {
  const gateway = gatewayOverride ?? new OpenAIModelGateway(injectedProxyUrl);
  const fallbackProxyUrl = injectedProxyUrl ?? 'https://api.weiqi.lol';
  const config = loadLLMConfig();
  const webTools = {
    get proxyUrl(): string {
      const isApp = typeof navigator !== 'undefined' && navigator.userAgent.includes('WeiqiApp');
      return isApp
        ? injectedProxyUrl ?? fallbackProxyUrl
        : loadActiveWebProxyOverride() ?? injectedProxyUrl ?? fallbackProxyUrl;
    },
    timeoutMs: config?.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS,
  };
  const appSniffer = new AppSnifferProvider();
  const captureDeps: BrowserCaptureDeps | undefined = appSniffer.isAvailable()
    ? { sniffer: appSniffer, timeoutMs: webTools.timeoutMs }
    : undefined;
  const capturePrimitives = captureDeps
    ? createBrowserCapturePrimitives(captureDeps)
    : [];
  return { gateway, webTools, captureDeps, capturePrimitives };
}
