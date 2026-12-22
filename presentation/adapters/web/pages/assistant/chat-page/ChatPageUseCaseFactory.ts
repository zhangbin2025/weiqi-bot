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
import type { MiniAppStore } from '../../../../../../application/mini-app/MiniAppStore';
import { createMiniAppDevToolKit } from '../../../../../../application/mini-app/MiniAppDevTools';
import { createLocalResourceReadToolKit } from '../../../../../../application/chat/LocalResourceReadTools';
import type { PluginArtifactService } from '../../../../../../application/plugin/PluginArtifactService';
import type { UserSkillStore } from '../../../../../../application/skill/dev/UserSkillStore';

/** ChatUseCase 的页面装配输入；每项依赖都由页面显式提供。 */
export interface ChatPageUseCaseDeps {
  gateway: IModelGateway;
  history: ChatHistoryManager;
  renderer: IMessageRenderer;
  pluginToolKit: ToolKit | undefined;
  miniAppStore: MiniAppStore;
  pluginArtifacts?: Pick<PluginArtifactService, 'list' | 'get'>;
  userSkills?: Pick<UserSkillStore, 'list'>;
  getRole(): ChatRoleId;
  webTools: WebFetchToolDeps;
  skills: SkillDeps;
  kvKit: KvKit;
  operatorRegistry: OperatorRegistry | undefined;
  captureDeps: BrowserCaptureDeps | undefined;
  remoteToolKitProvider: (() => Promise<ToolKit>) | undefined;
  memoryToolKit: ToolKit | undefined;
  loadSessionMemoryContext(sessionId: string): Promise<import('../../../../../../application/memory/MemoryPlugin').SessionMemoryContext>;
  createSessionMemoryToolKit: ((sessionId: string) => ToolKit) | undefined;
  githubToolKitProvider: (() => Promise<ToolKit | undefined>) | undefined;
  saveSessionKnowledge?: ((sessionId: string, modules: readonly string[], project?: { title: string; summary: string; content: string }) => Promise<void>) | undefined;
}

/** 集中维护 ChatUseCase 的构造参数顺序，页面只负责提供依赖。 */
export function createChatPageUseCase(deps: ChatPageUseCaseDeps): ChatUseCase {
  const localResourceToolKit = createLocalResourceReadToolKit({
    ...(deps.pluginArtifacts ? { plugins: deps.pluginArtifacts } : {}),
    ...(deps.userSkills ? { skills: deps.userSkills } : {}),
    miniApps: deps.miniAppStore,
  });
  return new ChatUseCase(
    deps.gateway,
    deps.history,
    deps.renderer,
    mergeToolKits(deps.pluginToolKit, createMiniAppDevToolKit(deps.miniAppStore)),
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
    localResourceToolKit,
    deps.saveSessionKnowledge,
  );
}

/** 将小程序开发 help 模块与执行器并入开发角色；工具 schema 仍由 help(mini-app) 按需开放。 */
function mergeToolKits(base: ToolKit | undefined, extra: ToolKit): ToolKit {
  if (!base) return extra;
  const tools = [...base.tools];
  const executors = { ...base.executors };
  for (const tool of extra.tools) {
    if (!tools.some((item) => item.name === tool.name)) tools.push(tool);
  }
  // help 模块工具不在 extra.tools 根列表中，但其 executor 必须随模块一起注册。
  for (const [name, execute] of Object.entries(extra.executors)) {
    if (!executors[name]) executors[name] = execute;
  }
  const resolvePrompt = async (value: ToolKit['systemPrompt']): Promise<string> =>
    value === undefined ? '' : typeof value === 'function' ? value() : value;
  const helpModules = { ...(base.helpModules ?? {}), ...(extra.helpModules ?? {}) };
  return {
    tools,
    executors,
    systemPrompt: async () => [await resolvePrompt(base.systemPrompt), await resolvePrompt(extra.systemPrompt)]
      .filter(Boolean).join('\n\n'),
    ...(Object.keys(helpModules).length ? { helpModules } : {}),
    ...(base.maxTurns !== undefined ? { maxTurns: base.maxTurns } : {}),
  };
}
