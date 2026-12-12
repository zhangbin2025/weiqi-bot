/** 自由聊天上下文构造；固定提示词全部通过 PromptManager 按 ID 读取。 */
import type { ModelPart } from '../model/IModelGateway';
import { getPromptText } from '../prompt/PromptManager';
import { attachmentsToModelParts, type ChatAttachment } from './ChatAttachment';

export let MEMORY_SYSTEM_PROMPT = '';
export let TASK_PLAN_SYSTEM_PROMPT = '';
export let CONVERSATION_SYSTEM_PROMPT = '';

/** 在应用装配完成后刷新导出快照，兼容现有调用方与测试。 */
export function refreshConversationPrompts(): void {
  MEMORY_SYSTEM_PROMPT = getPromptText('chat.memory.rules');
  TASK_PLAN_SYSTEM_PROMPT = '';
  CONVERSATION_SYSTEM_PROMPT = [getPromptText('chat.conversation.system'), getPromptText('chat.task-plan.core'), MEMORY_SYSTEM_PROMPT].filter(Boolean).join('\n\n');
}

/** 自定义 system 也保留最短的模块入口和用户控制原则，不注入任何模块详细规则。 */
export function ensureTaskPlanSystemPrompt(systemPrompt: string): string {
  const additions: string[] = [];
  const taskEntry = getPromptText('chat.task-plan.core');
  const memoryEntry = getPromptText('chat.memory.rules');
  if (!systemPrompt.includes(taskEntry)) additions.push(taskEntry);
  if (!systemPrompt.includes(memoryEntry)) additions.push(memoryEntry);
  return [systemPrompt, ...additions].filter(Boolean).join('\n\n');
}

/** 对话上下文限制。历史不裁剪、不压缩；是否超出真实上下文窗口由模型端点判定。 */
export const CONTEXT_LIMITS = { maxCharsPerMessage: 8000 } as const;

export interface ConversationHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
  attachments?: readonly ChatAttachment[];
  displayMarkdown?: string;
  contextLinked?: boolean;
}

/** 构造完整对话上下文；不按消息数量或字符预算裁剪历史。 */
export function buildConversationMessages(history: ReadonlyArray<ConversationHistoryMessage>): Array<ModelMessageForPrompt> {
  return [
    { role: 'system' as const, content: CONVERSATION_SYSTEM_PROMPT },
    ...history.map((message) => {
      const content = message.role === 'assistant' && message.contextLinked && message.displayMarkdown
        ? `${message.content}\n\n[用户引用的旁路输出]\n${message.displayMarkdown}`
        : message.content;
      if (!message.attachments?.length) return { role: message.role, content };
      const parts: ModelPart[] = [
        { type: 'text', text: content },
        ...attachmentsToModelParts(message.attachments as ChatAttachment[]),
      ];
      return { role: message.role, content: parts };
    }),
  ];
}

export function isContextOverflowError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /context[_ ]length|context window|maximum context|maximum number of tokens|too many tokens|token limit|prompt is too long|input too long|input exceeds|request exceeds.*tokens/i.test(message);
}

export const CONTEXT_CAPACITY_NOTICE = '当前会话的上下文容量已达到上限。为避免丢失前面的讨论，请新建会话继续；当前会话和完整聊天记录会保留。';

type ModelMessageForPrompt = { role: 'system' | 'user' | 'assistant'; content: string | ModelPart[] };
