import type { IModelGateway, ModelMessage } from '../model/IModelGateway';
import type { KvService } from '../skill/kv/KvService';
import { MiniAppStore } from './MiniAppStore';
import { getPromptText } from '../prompt/PromptManager';
import type { MiniAppChatMessage, MiniAppHostApi } from './MiniAppTypes';
import { fetchWebText, type WebFetchToolDeps } from '../chat/WebFetchTool';

const MAX_MESSAGES = 20;
const MAX_MESSAGE_CHARS = 8_000;
const MAX_TOTAL_CHARS = 24_000;
function normalizeMessages(
  messages: MiniAppChatMessage[],
): ModelMessage[] {
  if (!Array.isArray(messages) || messages.length > MAX_MESSAGES) {
    throw new Error(`对话最多允许 ${MAX_MESSAGES} 条消息`);
  }
  const totalChars = messages.reduce((total, message) => total + (typeof message?.content === 'string' ? message.content.length : 0), 0);
  if (totalChars > MAX_TOTAL_CHARS) throw new Error('小程序对话上下文过长，请开始新一轮问答');
  return messages.map((message) => {
    if (!message || !['user', 'assistant'].includes(message.role)) {
      throw new Error('小程序消息角色不合法');
    }
    if (typeof message.content !== 'string' || message.content.length > MAX_MESSAGE_CHARS) {
      throw new Error('小程序消息内容无效或过长');
    }
    return { role: message.role, content: message.content };
  });
}

/** 把小程序 API 请求代理到宿主 LLM、KV 与共享网络抓取服务，不向 iframe 暴露凭据。 */
export class MiniAppHostBridge {
  private readonly store: MiniAppStore;

  constructor(
    private readonly gateway: IModelGateway,
    private readonly kv: KvService,
    private readonly webTools: WebFetchToolDeps,
  ) {
    this.store = new MiniAppStore(kv);
  }

  async createHandoff(value: unknown): Promise<string> {
    return this.kv.putMiniAppHandoff(value);
  }

  createApi(
    appId: string,
    navigate?: (path: string, label?: string, query?: Record<string, string>, handoff?: unknown) => Promise<void>,
  ): MiniAppHostApi {
    return {
      chat: async (messages) => {
        if (!await this.store.get(appId)) throw new Error('小程序不存在');
        if (!this.gateway.isReady()) throw new Error('尚未配置 LLM');
        const result = await this.gateway.execute({
          task: 'chat.reply',
          messages: [
            { role: 'system', content: getPromptText('miniapp.runtime.chat.system') },
            ...normalizeMessages(messages),
          ],
          // 小程序常生成成批结构化内容，1200 tokens 会过早截断 JSON。
          // 使用专用输出预算；仍低于网关支持的 16384 上限。
          options: { maxTokens: 8192, timeoutMs: 120_000 },
        });
        if (result.truncated) {
          throw new Error(
            'LLM 输出达到 token 上限，内容被截断。当前模型或服务端可能不支持 8192 输出 tokens，' +
            '请减少小程序本批生成数量，或更换支持更长输出的模型后重试。',
          );
        }
        return result.text;
      },
      get: (key) => this.store.getData(appId, key),
      set: (key, value) => this.store.setData(appId, key, value),
      fetch: async (url, headers) => {
        if (!await this.store.get(appId)) throw new Error('小程序不存在');
        return fetchWebText(url, this.webTools, headers);
      },
      navigate: async (path, label, query, handoff) => {
        if (!await this.store.get(appId)) throw new Error('小程序不存在');
        if (!navigate) throw new Error('宿主未提供导航能力');
        await navigate(path, label, query, handoff);
      },
    };
  }
}
