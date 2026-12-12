import { ChatUseCase, type SkillDeps } from '../../../../../../application/chat/ChatUseCase';
import type { IModelGateway } from '../../../../../../application/model/IModelGateway';
import type { ChatHistoryManager } from '../../../../../../application/assistant/ChatHistoryManager';
import type { IMessageRenderer } from '../../../../../../application/assistant/IMessageRenderer';
import type { ChatRoleId } from '../../../../../../application/chat/ChatRole';
import type { ToolKit } from '../../../../../../application/chat/ToolLoop';
import type { WebFetchToolDeps } from '../../../../../../application/chat/WebFetchTool';
import type { BrowserCaptureDeps } from '../../../../../../application/chat/BrowserCapture';
import type { KvKit } from '../../../../../../application/skill/kv/KvKit';
import type { OperatorRegistry } from '../../../../../../application/plugin/OperatorRegistry';

/** ChatUseCase 的页面装配输入；每项依赖都由页面显式提供。 */
export interface ChatPageUseCaseDeps {
  gateway: IModelGateway;
  history: ChatHistoryManager;
  renderer: IMessageRenderer;
  pluginToolKit: ToolKit | undefined;
  getRole(): ChatRoleId;
  webTools: WebFetchToolDeps;
  skills: SkillDeps;
  kvKit: KvKit;
  operatorRegistry: OperatorRegistry | undefined;
  captureDeps: BrowserCaptureDeps | undefined;
  remoteToolKitProvider: (() => Promise<ToolKit>) | undefined;
  memoryToolKit: ToolKit | undefined;
  loadSessionMemoryContext(sessionId: string): Promise<string>;
  createSessionMemoryToolKit: ((sessionId: string) => ToolKit) | undefined;
  githubToolKitProvider: (() => Promise<ToolKit | undefined>) | undefined;
}

/** 集中维护 ChatUseCase 的构造参数顺序，页面只负责提供依赖。 */
export function createChatPageUseCase(deps: ChatPageUseCaseDeps): ChatUseCase {
  return new ChatUseCase(
    deps.gateway,
    deps.history,
    deps.renderer,
    deps.pluginToolKit,
    deps.getRole,
    deps.webTools,
    deps.skills,
    deps.kvKit,
    deps.operatorRegistry,
    deps.captureDeps,
    deps.remoteToolKitProvider,
    deps.memoryToolKit,
    deps.loadSessionMemoryContext,
    deps.createSessionMemoryToolKit,
    deps.githubToolKitProvider,
  );
}
