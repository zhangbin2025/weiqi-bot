import type { IModelGateway, ModelMessage } from '../model/IModelGateway';
import type { KvService } from '../skill/kv/KvService';
import { MiniAppStore } from './MiniAppStore';
import type { MiniAppChatMessage, MiniAppHostApi } from './MiniAppTypes';

const MAX_MESSAGES = 20;
const MAX_MESSAGE_CHARS = 8_000;
const MAX_TOTAL_CHARS = 24_000;
const SYSTEM_PROMPT = [
  '你是一个嵌入式小程序的问答助手。',
  '直接回答用户在当前小程序中的问题，保持上下文连贯。',
  '不要声称可以访问宿主凭据、文件或未提供的外部资源。',
].join('\n');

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

/** 把小程序 API 请求代理到宿主现有 LLM 与 KV 服务，不向 iframe 暴露凭据。 */
export class MiniAppHostBridge {
  private readonly store: MiniAppStore;

  constructor(
    private readonly gateway: IModelGateway,
    kv: KvService,
  ) {
    this.store = new MiniAppStore(kv);
  }

  createApi(appId: string): MiniAppHostApi {
    return {
      chat: async (messages) => {
        if (!await this.store.get(appId)) throw new Error('小程序不存在');
        if (!this.gateway.isReady()) throw new Error('尚未配置 LLM');
        const result = await this.gateway.execute({
          task: 'chat.reply',
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            ...normalizeMessages(messages),
          ],
          options: { maxTokens: 1200, timeoutMs: 45_000 },
        });
        return result.text;
      },
      get: (key) => this.store.getData(appId, key),
      set: (key, value) => this.store.setData(appId, key, value),
    };
  }
}
