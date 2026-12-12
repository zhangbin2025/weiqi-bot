/**
 * Assistant 消息渲染与历史持久化
 * @module application/assistant/AssistantMessageService
 */
import type { IMessageRenderer } from './IMessageRenderer';
import type { ChatHistoryManager } from './ChatHistoryManager';
import { createMessageId } from './MessageId';

/**
 * 消息渲染选项。
 * 保持与 AssistantUseCase 原有参数结构一致，避免抽取时改变调用语义。
 */
export interface AssistantMessageOptions {
  intent?: string | null;
  entities?: Record<string, any> | null;
  actionUrl?: string;
  actionText?: string;
  useTypewriter?: boolean;
  taskId?: string;
  variant?: 'chat';
  displayMarkdown?: string;
  attachments?: any[];
  showDeleteAction?: boolean;
}

/**
 * 统一管理助手消息的渲染和历史写入。
 * 正式消息的 DOM 与历史记录共用 messageId；临时提示不进入历史。
 */
export class AssistantMessageService {
  constructor(
    private readonly messageRenderer: IMessageRenderer,
    private chatHistoryManager: ChatHistoryManager,
  ) {}

  setChatHistoryManager(chatHistoryManager: ChatHistoryManager): void {
    this.chatHistoryManager = chatHistoryManager;
  }

  /** 渲染并落盘一条消息；DOM 删除标识与历史记录必须共用同一个 messageId。 */
  async renderAndStoreMessage(
    text: string,
    isUser: boolean,
    options: AssistantMessageOptions = {},
  ): Promise<void> {
    const messageId = createMessageId();
    await this.messageRenderer.renderMessage(
      text, isUser, options.intent, options.entities, options.actionUrl, options.actionText,
      options.useTypewriter, options.taskId, undefined, options.variant, options.displayMarkdown,
      options.attachments, options.showDeleteAction, messageId,
    );
    await this.chatHistoryManager.addMessage({
      messageId,
      role: isUser ? 'user' : 'assistant',
      content: text,
      ...(options.intent != null ? { intent: options.intent } : {}),
      ...(options.entities != null ? { entities: options.entities } : {}),
      ...(options.actionUrl !== undefined ? { actionUrl: options.actionUrl } : {}),
      ...(options.actionText !== undefined ? { actionText: options.actionText } : {}),
      ...(options.taskId !== undefined ? { taskId: options.taskId } : {}),
      ...(options.variant !== undefined ? { variant: options.variant } : {}),
      ...(options.displayMarkdown !== undefined ? { displayMarkdown: options.displayMarkdown } : {}),
      ...(options.attachments !== undefined ? { attachments: options.attachments } : {}),
    });
  }

  /** 仅渲染一条不进入历史、也不提供删除操作的临时提示。 */
  async renderTransientMessage(text: string): Promise<void> {
    await this.messageRenderer.renderMessage(
      text, false, null, null, undefined, undefined, false,
      undefined, undefined, undefined, undefined, undefined, false,
    );
  }

}
