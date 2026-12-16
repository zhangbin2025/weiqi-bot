/**
 * Chat 角色工具集装配。
 *
 * 这里只负责按角色组合工具 schema、executor 与 system prompt；
 * 对话生命周期、会话状态和 tool loop 仍由 ChatUseCase 管理。
 */
import type { IModelGateway, ModelMessage, ModelToolDefinition } from '../model/IModelGateway';
import type { PluginTraceStep } from '@domain/plugin/types';
import type { OperatorRegistry } from '../plugin/OperatorRegistry';
import type { ToolKit, ToolExecutor, ToolOutcome } from './ToolLoop';
import { getPromptText } from '../prompt/PromptManager';
import { createWebToolKit } from './WebToolLoop';
import { WEB_READ_PDF_TOOL, WEB_READ_IMAGE_TOOL } from './WebResourceTools';
import type { WebFetchToolDeps } from './WebFetchTool';
import {
  createBrowserCaptureToolKit,
  type BrowserCaptureDeps,
} from './BrowserCapture';
import type { SkillDeps } from './ChatUseCase';
import type { SkillRecipe } from '../skill/SkillTypes';
import { selectSkills } from '../skill/SkillSelector';
import { routeSkills } from '../skill/SkillRouter';
import { buildSkillToolParts } from '../skill/SkillRegistry';
import { buildWorkflowToolParts } from '../skill/WorkflowTool';
import { buildSkillSystemPrompt } from '../skill/SkillSystemPrompt';
import type { KvKit } from '../skill/kv/KvKit';
import {
  CONVERSATION_SYSTEM_PROMPT,
  ensureTaskPlanSystemPrompt,
} from './ConversationPrompt';

export interface ChatToolKitDeps {
  gateway: IModelGateway;
  webTools?: WebFetchToolDeps | undefined;
  skills?: SkillDeps | undefined;
  kvKit?: KvKit | undefined;
  operatorRegistry?: OperatorRegistry | undefined;
  captureDeps?: BrowserCaptureDeps | undefined;
  remoteToolKitProvider?: (() => Promise<ToolKit>) | undefined;
  pluginToolKit?: ToolKit | undefined;
  /** 远程角色按需读取本地自建资源；执行器仍在本地宿主运行。 */
  localResourceToolKit?: ToolKit | undefined;
  getPreviousSkillIds(): string[];
  setPreviousSkillIds(ids: string[]): void;
}

const SKILL_ROUTE_RECENT_USER_MESSAGES = 20;

/** 上下文里是否还带着图片 / PDF 附件（重放的历史附件也算） */
function hasAttachmentPart(messages: readonly ModelMessage[]): boolean {
  return messages.some((m) => {
    const c = m.content;
    return Array.isArray(c) && c.some((p) => p.type === 'image' || p.type === 'file');
  });
}

export async function buildChatToolKit(
  deps: ChatToolKitDeps,
    messages: ModelMessage[],
    hasNewParts: boolean,
    devMode: boolean,
    onTrace?: (step: PluginTraceStep) => void,
    sessionId?: string,
    signal?: AbortSignal,
  ): Promise<ToolKit> {
    let base = createWebToolKit(deps.webTools!);
    // 开发角色默认不暴露网页抓取工具；用户明确要求查阅网页时通过 help(web) 开放。
    const deferredWebTools = devMode
      ? base.tools.filter((tool) => ['web_fetch', 'web_cache_read'].includes(tool.name))
      : [];
    // PDF / 图片工具也不默认暴露；文件专题或命中技能明确引用时再开放。
    base = {
      ...base,
      tools: base.tools.filter((tool) =>
        !['web_read_pdf', 'web_read_image'].includes(tool.name)
        && !(devMode && ['web_fetch', 'web_cache_read'].includes(tool.name))),
    };
    // 通用浏览器内容采集：仅在非纯 Web（宿主 sniffer 可用）时由装配层注入。
    // 与 kv 同一套「去重 + 拼 system」口径；纯 Web 完全不挂，模型看不到任何 browser_capture*。
    const capture = deps.captureDeps
      ? createBrowserCaptureToolKit(deps.captureDeps)
      : undefined;
    if (capture) {
      const executors: Record<string, ToolExecutor> = { ...base.executors };
      for (const t of capture.tools) {
        const exec = capture.executors[t.name];
        if (exec && !executors[t.name]) {
          // 浏览器采集工具只保留 executor，help(browser) 后才向模型开放 schema。
          executors[t.name] = exec;
        }
      }
      base = { ...base, executors };
    }
    // 本地数据层：chat 超集，基础 web 工具之上恒定追加（同一套去重口径）。
    // kv_* 是通用能力，不依赖技能命中；技能配方也可在 primitives 里引用同名原语。
    // 开发角色不预加载通用 KV 工具；小程序使用隔离的 miniapp.storage，技能模块再按需展开。
    const kv = devMode ? undefined : deps.kvKit;
    if (kv) {
      const tools = [...base.tools];
      const executors: Record<string, ToolExecutor> = { ...base.executors };
      for (const p of kv.primitives) {
        if (!executors[p.name]) {
          tools.push(p.definition);
          executors[p.name] = async (argsJson: string) => {
            const parsed: unknown = JSON.parse(argsJson);
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('工具参数必须是 JSON 对象');
            const r = await p.execute(parsed as Record<string, unknown>);
            const out: ToolOutcome = { observation: r.observation, ok: r.ok, detail: r.detail };
            if (r.actionLink) out.actionLink = r.actionLink;
            if (r.displayMarkdown) out.displayMarkdown = r.displayMarkdown;
            if (r.assistantAttachment) out.assistantAttachment = r.assistantAttachment;
            if (r.preparatory) out.preparatory = true;
            return out;
          };
        }
      }
      base = { ...base, tools, executors };
    }
    // 开发角色不加载在线/本地技能目录，也不运行技能路由。只有 help(skill) 后才进入技能开发。
    let recipes: readonly SkillRecipe[] = [];
    if (!devMode) {
      try {
        recipes = deps.skills ? await deps.skills.loadSkills() : [];
      } catch {
        recipes = [];
      }
    }
    // 附件导入是「预览 → 用户确认 → 写库」两阶段：确认那一轮没有新附件，
    // 但历史里的图片 / PDF 附件仍随完整会话上下文重放。用它保持导入技能挂载；
    // 上下文容量由模型端点判断，超限时提示新建会话。
    const contextHasAttachment = hasNewParts || hasAttachmentPart(messages);
    // LLM 技能路由：目录只用 id / name / summary；输入只取最近 20 条用户消息
    // 作为路由信号（不影响下方发送给模型的完整会话历史）+ 宿主结构化上下文。失败 → 空激活，
    // 不回落关键词、不重试、不打断对话。
    const recentUserTexts = messages
      .filter((m) => m.role === 'user')
      .slice(-SKILL_ROUTE_RECENT_USER_MESSAGES)
      .map((m) => (typeof m.content === 'string'
        ? m.content
        : m.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n')));
    // 路由器看不到文件二进制内容；把安全的文件名 / MIME 元数据一并提供，
    // 否则它只知道「有附件」，无法判断用户说「导入赛事」时附带的是 PDF 还是图片。
    const attachmentHints = messages.flatMap((message) => {
      if (!Array.isArray(message.content)) return [];
      return message.content.flatMap((part) => {
        if (part.type !== 'file' && part.type !== 'image') return [];
        const kind = part.type === 'file' ? '文件' : '图片';
        const details = [part.label, part.mimeType].filter(Boolean).join(', ');
        return [details ? `${kind}(${details})` : kind];
      });
    });
    const routeInput = {
      recentUserTexts,
      hasAttachments: contextHasAttachment,
      attachmentHints,
      previousSkillIds: deps.getPreviousSkillIds(),
    };
    let routedIds: string[] = [];
    // 没有已启用配方就没有可路由的目录：空集短路，不发这次模型调用。
    // 这不是「省一次调用维护词表」，而是没有候选集时的自然行为。
    if (recipes.length > 0) {
      try {
        routedIds = deps.skills?.routeSkills
          ? await deps.skills.routeSkills(recipes, routeInput, signal)
          : (await routeSkills(deps.gateway, recipes, routeInput, signal)).skillIds;
        if (signal?.aborted) throw new DOMException('当前响应已结束', 'AbortError');
        // 默认路由的 reason 供未来可观测性使用，当前静默降级不消费。
      } catch (error) {
        if (signal?.aborted) throw error;
        routedIds = [];
      }
    }
    // 激活前硬检查：只认路由 id + 原语全部存在（见 SkillSelector）。
    const active = deps.skills
      ? selectSkills(
        routedIds, contextHasAttachment, recipes, deps.skills.primitives,
      )
      : [];
    // 下一轮的承接语靠这个信号续上；本轮没激活就清空，避免技能粘连。
    // 路由失败完全静默：不写模型上下文 / 会话历史 / 过程块，正常对话继续，
    // 避免一次旁路调用失败打断用户。
    deps.setPreviousSkillIds(active.map((s) => s.id));
    const dev = devMode ? deps.skills?.devKit : undefined;

    // 闲聊且无命中：逐字返回基础 kit（零额外 token、无 system 覆盖）。
    // 挂了 kv 就必须走拼装路径，让它的 system 说明进入本轮（ToolLoop 是替换制）。
    // 例外：有带 workflow 的配方时即使散文路径没命中也要挂 run_workflow（活性由 workflow 字段判）。
    const kvSuffix = kv?.systemSuffix ?? '';
    // 浏览器采集说明与工具 schema 一样，统一由 help(browser) 按需开放。
    const captureSystem = '';
    const hitWorkflow = deps.operatorRegistry
      ? active.filter((s) => s.workflow !== undefined)
      : [];
    console.info('[wf-diag] buildChatToolKit() before mount', {
      devMode, devKit: dev !== undefined,
      operatorRegistry: deps.operatorRegistry !== undefined,
      recipes: recipes.length,
      recipesWithWorkflow: recipes.filter((s) => s.workflow !== undefined).length,
      recipeIds: recipes.map((s) => s.id),
      routedIds, active: active.map((s) => s.id),
      hitWorkflow: hitWorkflow.map((s) => s.id),
    });
    // run_workflow 不属于开发角色基础工具；仅在 help(skill) 后作为技能专题工具开放。
    const workflowActive: readonly SkillRecipe[] = hitWorkflow;
    console.info('[wf-diag] buildChatToolKit() mount decision', {
      workflowActive: workflowActive.map((s) => s.id),
      withWorkflow: workflowActive.filter((s) => s.workflow !== undefined).map((s) => s.id),
      willReturnBase: active.length === 0 && !dev && !kvSuffix && !captureSystem && workflowActive.length === 0,
      willMountWf: Boolean(deps.operatorRegistry) && workflowActive.length > 0,
    });
    if (active.length === 0 && !dev && !kvSuffix && !captureSystem && workflowActive.length === 0 && !devMode) return base;

    const parts = deps.skills
      ? buildSkillToolParts(active, deps.skills.primitives)
      : { tools: [] as ModelToolDefinition[], executors: {} as Record<string, ToolExecutor> };
    const tools = [...base.tools];
    const executors: Record<string, ToolExecutor> = { ...base.executors };
    const appendTool = (t: ModelToolDefinition, exec: ToolExecutor | undefined): void => {
      if (!exec) return;
      if (!tools.some((existing) => existing.name === t.name)) tools.push(t);
      if (!executors[t.name]) executors[t.name] = exec;
    };
    for (const t of parts.tools) appendTool(t, parts.executors[t.name]);
    // PDF / 图片属于基础媒体工具而非 BasicPrimitives；技能明确引用时仍应直接开放。
    const requestedResourceTools = new Set(active.flatMap((skill) => skill.primitives));
    for (const tool of [WEB_READ_PDF_TOOL, WEB_READ_IMAGE_TOOL]) {
      if (requestedResourceTools.has(tool.name)) appendTool(tool, executors[tool.name]);
    }

    // 阶段二：有 operatorRegistry 时并列挂一个 run_workflow；dev 恒定挂，
    // chat 仅在本轮有带 workflow 的配方时挂。
    // 去重按 name、沿用既有顺序（appendTool 已保证同名不覆盖基础工具）。
    // 散文路径（buildSkillToolParts）原样保留，不删、不写兼容桥（B 决策）。
    if (deps.operatorRegistry && workflowActive.length > 0) {
      // chat 只在本轮命中 workflow 技能时开放；开发角色的 workflow 工具在 help(skill) 后开放。
      const wf = buildWorkflowToolParts(
        workflowActive, deps.operatorRegistry, onTrace, false,
      );
      console.info('[wf-diag] buildChatToolKit() wf parts', {
        returnedTools: wf.tools.map((t) => t.name),
        returnedExecutors: Object.keys(wf.executors),
        chatToolsAfterAppend: [...tools, ...wf.tools.map((t) => t.name)],
      });
      for (const t of wf.tools) appendTool(t, wf.executors[t.name]);
    }

    // 基础 system：闲聊 system + 本轮命中技能说明（active 为空时就是闲聊 system 本身）
    let systemPrompt = buildSkillSystemPrompt(CONVERSATION_SYSTEM_PROMPT, active);
    let skillWorkflowTools: ModelToolDefinition[] = [];
    if (dev) {
      for (const [name, execute] of Object.entries(dev.executors)) {
        if (!executors[name]) executors[name] = execute;
      }
      if (deps.operatorRegistry) {
        const workflow = buildWorkflowToolParts([], deps.operatorRegistry, onTrace, true, dev.workflowHooks);
        skillWorkflowTools = workflow.tools;
        for (const [name, execute] of Object.entries(workflow.executors)) {
          if (!executors[name]) executors[name] = execute;
        }
      }
    }
    // ToolLoop.systemPrompt 是替换制，因此域清单与边界说明必须追加到已拼好的
    // 完整 system 尾部，不冲掉闲聊 / 技能 / 技能开发说明。
    if (kvSuffix) systemPrompt = `${systemPrompt}\n\n${kvSuffix}`;
    if (captureSystem) systemPrompt = `${systemPrompt}\n\n${captureSystem}`;
    const helpModules: NonNullable<ToolKit['helpModules']> = { ...(base.helpModules ?? {}) };
    if (devMode) {
      helpModules.web = {
        content: getPromptText('module.web.help'),
        tools: deferredWebTools,
      };
    }
    if (dev) {
      helpModules.skill = {
        content: async () => {
          let content = dev.systemSuffix;
          // 算子清单是动态片段（插件启停会刷新），仅在 help(skill) 时求值。
          if (dev.operatorSuffix) {
            const ops = dev.operatorSuffix();
            if (ops) content = `${content}\n\n${ops}`;
          }
          return content;
        },
        tools: [...dev.tools, ...skillWorkflowTools],
      };
    }
    return {
      tools, executors, systemPrompt,
      ...(Object.keys(helpModules).length ? { helpModules } : {}),
    };
  }

  /** 「远程」角色：闲聊工具集 + 已连接 MCP 服务动态提供的工具；不加载技能开发工具。 */
function mergeToolKits(base: ToolKit, extra: ToolKit, ensureTaskPlan = false): ToolKit {
    const tools = [...base.tools];
    const executors: Record<string, ToolExecutor> = { ...base.executors };
    for (const tool of extra.tools) {
      const execute = extra.executors[tool.name];
      if (execute && !executors[tool.name]) {
        tools.push(tool);
        executors[tool.name] = execute;
      }
    }
    const basePrompt = base.systemPrompt;
    const extraPrompt = extra.systemPrompt;
    const systemPrompt = async (): Promise<string> => {
      const first = basePrompt === undefined ? '' : (typeof basePrompt === 'function' ? await basePrompt() : basePrompt);
      const second = extraPrompt === undefined ? '' : (typeof extraPrompt === 'function' ? await extraPrompt() : extraPrompt);
      const combined = [first, second].filter(Boolean).join('\n\n');
      return ensureTaskPlan ? ensureTaskPlanSystemPrompt(combined) : combined;
    };
    return {
      tools,
      executors,
      systemPrompt,
      ...((base.helpModules || extra.helpModules)
        ? { helpModules: { ...(base.helpModules ?? {}), ...(extra.helpModules ?? {}) } }
        : {}),
      ...(base.maxTurns !== undefined ? { maxTurns: base.maxTurns } : {}),
    };
  }

  /** 「远程」角色：本地只读自建资源工具 + 闲聊工具集 + 已连接 MCP 服务工具。 */
export async function buildRemoteToolKit(
  deps: ChatToolKitDeps,
    messages: ModelMessage[],
    hasNewParts: boolean,
    onTrace?: (step: PluginTraceStep) => void,
    sessionId?: string,
    signal?: AbortSignal,
  ): Promise<ToolKit> {
    const chat = await buildChatToolKit(deps, messages, hasNewParts, false, onTrace, sessionId, signal);
    // 本地资源读取器始终由浏览器宿主执行；即使 MCP 服务暂时不可用，也保留只读能力。
    const local = deps.localResourceToolKit
      ? mergeToolKits(chat, deps.localResourceToolKit)
      : chat;
    if (!deps.remoteToolKitProvider) return local;
    try {
      const remote = await deps.remoteToolKitProvider();
      return mergeToolKits(local, remote, true);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn('[remote-mcp] 工具装配失败：', message);
      const basePrompt = local.systemPrompt;
      const systemPrompt = async (): Promise<string> => {
        const base = basePrompt === undefined ? '' : (typeof basePrompt === 'function' ? await basePrompt() : basePrompt);
        return [base, `远程服务当前不可用：${message}。本轮不要声称已执行远程操作。`].filter(Boolean).join('\n\n');
      };
      return { ...local, systemPrompt };
    }
  }

  /**
   * 「开发」角色保留基础 Chat 能力，但不加载技能目录、不运行技能路由，也不默认开放 KV、
   * 技能、工作流、插件或小程序工具。小程序 / 技能 / 插件各自通过 help 模块按需开放；
   * system 只追加轻量开发入口。插件工件清单仅在 help(plugin) 时动态读取。
   * 所有模块仍共用同一个 ToolLoop；maxTurns 沿用插件集（含 codegen 修复预算）。
   */
export async function buildDevToolKit(
  deps: ChatToolKitDeps,
    messages: ModelMessage[],
    hasNewParts: boolean,
    onTrace?: (step: PluginTraceStep) => void,
    sessionId?: string,
    signal?: AbortSignal,
  ): Promise<ToolKit> {
    const plugin = deps.pluginToolKit;
    const chat = await buildChatToolKit(deps, messages, hasNewParts, true, onTrace, sessionId, signal);
    console.info('[wf-diag] buildDevToolKit() before merge', {
      pluginPresent: plugin !== undefined,
      pluginTools: plugin?.tools.map((t) => t.name) ?? [],
      chatTools: chat.tools.map((t) => t.name),
      chatHasRunWorkflow: chat.tools.some((t) => t.name === 'run_workflow'),
    });
    if (!plugin) return chat; // 插件系统未装配：降级为 chat 超集
    const tools = [...chat.tools];
    const executors: Record<string, ToolExecutor> = { ...chat.executors };
    // 执行器可属于按需 help 模块；不要求它们出现在 kit.tools 根列表。
    for (const [name, execute] of Object.entries(plugin?.executors ?? {})) {
      if (!executors[name]) executors[name] = execute;
    }
    const pluginSystem = plugin?.systemPrompt;
    const chatSystem = chat.systemPrompt;
    const resolveSystem = async (value: ToolKit['systemPrompt']): Promise<string> =>
      value === undefined ? '' : (typeof value === 'function' ? await value() : value);
    const chatSystemContent = await resolveSystem(chatSystem);
    const miniAppEntry = getPromptText('miniapp.dev.entry');
    const systemPrompt = ensureTaskPlanSystemPrompt([chatSystemContent, miniAppEntry].filter(Boolean).join('\n\n'));
    const hasPluginModule = pluginSystem !== undefined;
    const helpModules = {
      ...(chat.helpModules ?? {}),
      ...(plugin?.helpModules ?? {}),
      ...(hasPluginModule ? {
        plugin: {
          content: async () => resolveSystem(pluginSystem),
          tools: (plugin?.tools ?? []).filter((tool) => !tool.name.startsWith('miniapp_')),
        },
      } : {}),
    };
    console.info('[wf-diag] buildDevToolKit() after merge', {
      finalTools: tools.map((t) => t.name),
      hasRunWorkflow: tools.some((t) => t.name === 'run_workflow'),
      hasSkillWrite: tools.some((t) => t.name === 'skill_write'),
      hasDebug: typeof (tools.find((t) => t.name === 'run_workflow')?.parameters as
        { properties?: Record<string, unknown> } | undefined)?.properties?.['debug'] !== 'undefined',
    });
    return {
      tools, executors, systemPrompt, helpModules,
      ...(plugin?.maxTurns !== undefined ? { maxTurns: plugin.maxTurns } : {}),
    };
  }


