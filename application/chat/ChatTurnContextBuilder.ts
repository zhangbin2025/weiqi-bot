import type { ModelMessage } from '../model/IModelGateway';
import type { ChatMessage } from '../assistant/ChatHistoryManager';
import { isChatAttachmentRef, type ChatAttachmentEntry } from './ChatAttachmentStore';
import { getActivePromptManager } from '../prompt/PromptManager';
import { buildConversationMessages } from './ConversationPrompt';
import type { ChatAttachment } from './ChatAttachment';
import type { SessionMemoryContext } from '../memory/MemoryPlugin';
import { buildTaskResourcesContext, isResumableTaskPlan, type TaskPlan } from './TaskPlan';

export interface ChatTurnContextDeps {
  getMessages(): ChatMessage[];
  getSessionMessages?: ((sessionId?: string) => Promise<ChatMessage[]>) | undefined;
  resolveAttachmentsForModel?: ((messageIndexes?: readonly number[], sessionId?: string) => Promise<ChatMessage[]>) | undefined;
  getCurrentTaskPlan?: ((sessionId?: string) => Promise<TaskPlan | null>) | undefined;
  getSessionTaskPlans?: ((sessionId: string) => Promise<TaskPlan[]>) | undefined;
  setCurrentTaskPlanStatus?: ((status: TaskPlan['status'], sessionId?: string) => Promise<TaskPlan | null>) | undefined;
  loadSessionMemoryContext?: ((sessionId: string) => Promise<SessionMemoryContext>) | undefined;
  getSessionInitialContext?: ((sessionId: string) => Promise<string>) | undefined;
}

export interface ChatTurnContext {
  messages: ModelMessage[];
  currentTaskPlan: TaskPlan | null;
  taskPlan: TaskPlan | null;
  readCurrentTaskPlan(): Promise<TaskPlan | null>;
  restoredToolModules: string[];
}

/** 读取本轮会话历史、解析附件，并注入会话级记忆与任务资源上下文。 */
export async function buildChatTurnContext(
  deps: ChatTurnContextDeps,
  sessionId?: string,
): Promise<ChatTurnContext> {
  const currentHistory = deps.getSessionMessages
    ? await deps.getSessionMessages(sessionId)
    : deps.getMessages();
  const history = deps.resolveAttachmentsForModel
    ? await deps.resolveAttachmentsForModel(undefined, sessionId)
    : currentHistory;
  // 历史层保存的是附件引用或附件本体；模型上下文只接受已解析的附件本体。
  const conversationHistory = history.map((message) => ({
    role: message.role,
    content: message.content,
    ...(message.contextLinked && message.displayMarkdown ? { displayMarkdown: message.displayMarkdown } : {}),
    ...(message.contextLinked ? { contextLinked: true } : {}),
    ...(message.attachments
      ? { attachments: message.attachments.filter((entry: ChatAttachmentEntry): entry is ChatAttachment => !isChatAttachmentRef(entry)) }
      : {}),
  }));
  const messages = buildConversationMessages(conversationHistory);

  if (sessionId && deps.getSessionInitialContext) {
    const initialContext = await deps.getSessionInitialContext(sessionId);
    if (initialContext.trim()) {
      messages.splice(1, 0, { role: 'system', content: initialContext });
    }
  }

  let restoredToolModules: string[] = [];
  if (sessionId && deps.loadSessionMemoryContext) {
    const memory = await deps.loadSessionMemoryContext(sessionId);
    restoredToolModules = memory.toolModules;
    if (memory.projectContext.trim()) {
      messages.splice(1, 0, {
        role: 'system',
        content: getActivePromptManager().render('memory.session.context', { memoryContext: memory.projectContext }),
      });
    }
  }

  const readCurrentTaskPlan = async (): Promise<TaskPlan | null> =>
    deps.getCurrentTaskPlan ? deps.getCurrentTaskPlan(sessionId) : null;
  const currentTaskPlan = await readCurrentTaskPlan();

  if (sessionId && deps.getSessionTaskPlans) {
    const boundPlans = await deps.getSessionTaskPlans(sessionId);
    const resourceContext = buildTaskResourcesContext(boundPlans);
    if (resourceContext.trim()) messages.splice(1, 0, { role: 'system', content: resourceContext });
  }

  // 任务只在显式绑定到当前会话时进入本轮执行上下文。
  const belongsToCurrentSession = Boolean(sessionId && currentTaskPlan);
  const resumeCurrentTask = isResumableTaskPlan(currentTaskPlan) && belongsToCurrentSession;
  let taskPlan = resumeCurrentTask ? currentTaskPlan : null;
  if (taskPlan?.status === 'failed' && deps.setCurrentTaskPlanStatus) {
    taskPlan = await deps.setCurrentTaskPlanStatus('running', sessionId) ?? taskPlan;
  }

  return { messages, currentTaskPlan, taskPlan, readCurrentTaskPlan, restoredToolModules };
}
