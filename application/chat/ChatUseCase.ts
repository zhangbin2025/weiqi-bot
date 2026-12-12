/**
 * 对话用例
 * @module application/chat/ChatUseCase
 *
 * 职责：处理一条用户消息 —— 渲染、写历史、拼上下文、调模型网关、渲染回复。
 *
 * 分流依据不是「猜这句话属于哪个意图」，而是用户显式选定的模型角色（ChatRole）。
 * 两个角色共用**同一个**标准 tool-calling agent loop（ToolLoop.ts）：
 * - chat 角色：挂网页 / PDF / 图片工具，system 用 CONVERSATION_SYSTEM_PROMPT，source='web'；
 *   命中技能时按配方引用的原语追加工具与技能说明。
 * - dev「开发」角色：chat 超集与插件工具集（列/查/写/试算/启停/删除/应用/回滚）
 *   取并集，外加技能开发工具集；system 以插件工具集的动态清单为主，
 *   再追加技能说明 / 技能开发说明 / 本地数据层说明，source='plugin'。
 *
 * 角色只决定「挂哪套 tools + 注入哪段 system + 过程块标题」，不再有两套循环、
 * 不再有自造 JSON 动作协议，也不再有「调试步骤白名单」。新增能力 = 往工具集登记，
 * 本用例一行不改。角色由页面注入，用例本身不持久化、不猜测。
 *
 * 安全边界（沿用，不能因为合并分流而绕过）：
 * - 「/」开头只渲染提示，不写历史（避免 apiKey 明文落盘）。
 * - 模型失败只渲染错误、不写进历史；用户消息仍保留。
 * - 所有回复无条件经 safeReply 转义（渲染器用 marked/innerHTML，这是唯一防线）。
 * - loop 内部的 tool_calls / tool 观察只存在单次 turn 内存里，不写历史。
 * - 过程块懒建：纯闲聊、plugin 角色纯问答（无工具调用）都不挂空壳。
 */

import type { IModelGateway, ModelMessage } from '../model/IModelGateway';
import { getActivePromptManager, getPromptText } from '../prompt/PromptManager';
import type { ChatHistoryManager } from '../assistant/ChatHistoryManager';
import type { IMessageRenderer } from '../assistant/IMessageRenderer';
import type { ChatAttachment } from './ChatAttachment';
import { prepareLocalFiles, type LocalFileInput } from './ChatInputPreparer';
export type { LocalFileInput } from './ChatInputPreparer';
import { describeAttachment } from './ChatAttachment';
import {
  buildConversationMessages, isContextOverflowError,
  CONTEXT_CAPACITY_NOTICE, CONTEXT_LIMITS, CONVERSATION_SYSTEM_PROMPT,
} from './ConversationPrompt';
import { clampTitle, generateSessionTitle } from './SessionTitle';
import type { PdfPageSelection } from './PdfImageConverter';
import { getRole, type ChatRoleId } from './ChatRole';
import type { PluginTraceStep } from '@domain/plugin/types';
import type { OperatorRegistry } from '../plugin/OperatorRegistry';
import { runToolLoop, type ToolKit, type ToolLoopResult, type ToolExecutor } from './ToolLoop';
import { buildChatToolKit, buildRemoteToolKit, buildDevToolKit } from './ChatToolKitBuilder';
import { createWebToolKit } from './WebToolLoop';
import { WEB_READ_PDF_TOOL, WEB_READ_IMAGE_TOOL } from './WebResourceTools';
import type { WebFetchToolDeps } from './WebFetchTool';
import {
  BROWSER_CAPTURE_TOOL, BROWSER_CAPTURE_READ_TOOL, BROWSER_CAPTURE_LIST_TOOL,
  type BrowserCaptureDeps,
} from './BrowserCapture';
import { safeReply } from './safeReply';
import { createTaskPlanToolKit, createTaskResourceToolKit } from './TaskPlanTools';
import { createHelpToolKit } from './HelpTools';
import type { TaskPlan } from './TaskPlan';
import type { SkillPrimitive, SkillRecipe } from '../skill/SkillTypes';
import type { SkillDevKit } from '../skill/dev/SkillDevTools';
import type { SkillRouteInput } from '../skill/SkillRouter';
import { beginUserTurn } from '../skill/SkillTurn';

/** 拦截「/」开头：chat 页零命令体系，配置请回功能助手 */
export const SLASH_COMMAND_HINT = '对话页不支持命令，模型配置请回到功能助手操作。';
export const NOT_READY_HINT = '尚未配置 LLM，请回到功能助手执行 /llm 配置后再来对话。';

/** 非 dev 的 agent 角色缺插件工具集时的提示（页面始终可用，不抛错） */
export const AGENT_UNAVAILABLE_HINT =
  '插件系统未能加载，当前无法使用「开发」角色的插件能力。请刷新重试，或切回「闲聊」角色继续对话。';

const SKILL_ROUTE_RECENT_USER_MESSAGES = 20;

export function isSlashCommand(text: string): boolean {
  return text.trim().startsWith('/');
}

/**
 * 在线技能配方的可选装配（ChatUseCase 第 7 个构造参数）。
 *
 * 安全边界：在线资源只有 JSON 描述，primitives 是宿主内置且固定的执行器注册表。
 * 在线配方只能引用注册表里已有的原语名，永远不携带可执行代码；缺原语的配方
 * 由 selectSkills 整条跳过（在线允许领先宿主版本）。
 */
export interface SkillDeps {
  /** 每条用户消息调用一次，返回内置 + 在线 + 本地自建合并后的配方清单；失败应自行回落内置 */
  loadSkills(): Promise<SkillRecipe[]>;
  /**
   * 可选：技能路由。缺省时由宿主用当前 gateway 做一次轻量 LLM 路由
   * （见 SkillRouter.routeSkills）；注入桩主要用于测试或特殊装配，不改路由契约。
   * 返回本轮要激活的技能 id，宿主仍会用 selectSkills 过原语硬门槛。
   */
  routeSkills?: (
    recipes: readonly SkillRecipe[],
    input: SkillRouteInput,
    signal?: AbortSignal,
  ) => Promise<string[]>;
  /** 宿主原语注册表：name → 声明 + 执行器 */
  primitives: ReadonlyMap<string, SkillPrimitive>;
  /**
   * 可选：技能开发角色的增量工具集（skill_list / skill_write + 开发 system 片段）。
   * 只有当前角色是 skill-dev 时才挂；闲聊角色完全不接触（零额外 token）。
   */
  devKit?: SkillDevKit;
}

/** send() 的可选参数：用户直接附加的本地文件 */
export interface SendOptions {
  files?: LocalFileInput[];
  /** PDF 处理方式：默认端侧提取文字，也可转换为页面图片。 */
  pdfMode?: 'text' | 'images';
  /** 图片模式下，PDF 超过自动页数上限时由页面询问用户选择页码范围。 */
  selectPdfPages?: PdfPageSelection;
  onPdfProgress?: (filename: string, completed: number, total: number) => void;
  /** 用户结束当前消息响应。 */
  signal?: AbortSignal;
  /** 发送开始时绑定的会话；异步预处理期间切换页面焦点也不能改变消息归属。 */
  sessionId?: string;
}

/** 上下文里是否还带着图片 / PDF 附件（重放的历史附件也算） */
function hasAttachmentPart(messages: readonly ModelMessage[]): boolean {
  return messages.some((m) => {
    const c = m.content;
    return Array.isArray(c) && c.some((p) => p.type === 'image' || p.type === 'file');
  });
}

/** 过程块标题：按角色区分，展示层按 source 再区分步骤标签 */
const WEB_TRACE_TITLE = '🌐 访问过程';
const PLUGIN_TRACE_TITLE = '🔧 开发过程';
const REMOTE_TRACE_TITLE = '🌐 远程过程';

/** 从尚未闭合的工具参数 JSON 中读取 content 字符串前缀，正确解码 JSON 转义。 */
function readPartialJsonStringField(json: string, field: string): string | null {
  const key = `"${field}"`;
  const keyAt = json.indexOf(key);
  if (keyAt < 0) return null;
  let i = keyAt + key.length;
  while (i < json.length && /\s/.test(json[i]!)) i++;
  if (json[i++] !== ':') return null;
  while (i < json.length && /\s/.test(json[i]!)) i++;
  if (json[i++] !== '"') return null;
  let value = '';
  while (i < json.length) {
    const ch = json[i++]!;
    if (ch === '"') return value;
    if (ch !== '\\') { value += ch; continue; }
    if (i >= json.length) break;
    const escaped = json[i++]!;
    const simple: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
    if (escaped in simple) value += simple[escaped]!;
    else if (escaped === 'u') {
      const hex = json.slice(i, i + 4);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) break;
      value += String.fromCharCode(parseInt(hex, 16));
      i += 4;
    } else break;
  }
  return value;
}

export class ChatUseCase {
  /** 上一轮激活的技能 id：供「好的 / 确认」这类承接语的路由信号，纯内存不落盘 */
  private previousSkillIds: string[] = [];

  constructor(
    private readonly gateway: IModelGateway,
    private readonly history: ChatHistoryManager,
    private readonly renderer: IMessageRenderer,
    /** 装配后 plugin 角色才有的插件工具集；不传则 plugin 角色给明确提示 */
    private readonly pluginToolKit?: ToolKit,
    /** 当前角色由页面提供（角色绑定会话）。不传则默认闲聊。 */
    private readonly roleProvider?: () => ChatRoleId,
    /** chat 角色的网络工具依赖（proxyUrl / timeoutMs）。不传则退回纯文本单次调用 */
    private readonly webTools?: WebFetchToolDeps,
    /** 可选：在线技能配方（仅 chat 角色生效）。不传则行为与旧版完全一致。 */
    private readonly skills?: SkillDeps,
    /**
     * 可选：Skill 本地数据层（kv_* 原语 + system 说明）。chat / skill-dev 角色恒定挂载，
     * 不传则完全不挂，既有测试与精简装配逐字沿用旧行为。plugin 开发角色不接触。
     */
    private readonly kvKit?: KvKit,
    /**
     * 阶段二第 10 参（放最后，不动前 9 参顺序）：宿主统一算子表。
     * 只在 chat 角色且本轮有带 workflow 的配方时挂 run_workflow 工具；
     * 不传则阶段二 workflow 能力整条不挂，既有装配 / 测试零变化。
     */
    private readonly operatorRegistry?: OperatorRegistry,
    /**
     * 阶段二第 11 参（放最后，不动前 10 参顺序）：通用浏览器内容采集依赖。
     * 仅非纯 Web 环境由 ChatPage 注入（AppSnifferProvider.isAvailable() 为真）；
     * 不传则 browser_capture* 工具与 system 说明整条不挂，既有装配 / 测试零变化。
     */
    private readonly captureDeps?: BrowserCaptureDeps,
    /** 可选：远程角色使用的通用 MCP 工具集。 */
    private readonly remoteToolKitProvider?: () => Promise<ToolKit>,
    /** 用户明确提出记忆操作时才动态挂载的记忆工具集。 */
    private readonly memoryToolKit?: ToolKit,
    /** 当前会话显式绑定的记忆；每轮按 sessionId 读取，未绑定时不产生额外上下文。 */
    private readonly loadSessionMemoryContext?: (sessionId: string) => Promise<string>,
    /** 为本轮所属会话创建记忆工具，确保显式读取绑定到发起请求的会话而非当前页面焦点。 */
    private readonly createSessionMemoryToolKit?: (sessionId: string) => ToolKit,
    /** 启用的 GitHub 插件：所有角色共享，工具仅在 help(github) 后开放。 */
    private readonly githubToolKitProvider?: () => Promise<ToolKit | undefined>,
  ) {}

  isReady(): boolean {
    return this.gateway.isReady();
  }

  /**
   * 仅在用户打开记忆面板时调用：让模型根据当前会话，从有限的标题/摘要候选中挑选相关记忆。
   * 不传记忆正文、不执行绑定；模型只返回候选 ID，最终仍由用户确认。
   */
  async recommendMemoryIds(
    conversationContext: string,
    candidates: readonly { id: string; title: string; summary: string }[],
  ): Promise<string[] | null> {
    if (candidates.length === 0) return [];
    if (!this.gateway.isReady() || !conversationContext.trim()) return null;
    const limited = candidates.slice(0, 30);
    try {
      const result = await this.gateway.execute({
        task: 'memory.recommend',
        messages: [
          {
            role: 'system',
            content: getActivePromptManager().get('memory.recommend.system'),
          },
          {
            role: 'user',
            content: JSON.stringify({ conversation: conversationContext.slice(-4000), candidates: limited }),
          },
        ],
        options: { jsonMode: true, maxTokens: 512, timeoutMs: 20_000 },
      });
      const parsed = JSON.parse(result.text) as { memoryIds?: unknown };
      if (!Array.isArray(parsed.memoryIds)) return null;
      const allowed = new Set(limited.map((item) => item.id));
      return [...new Set(parsed.memoryIds.filter((id): id is string => typeof id === 'string' && allowed.has(id)))].slice(0, 8);
    } catch {
      // 推荐失败不影响对话与手动查找；页面会回退到本地相关性排序。
      return null;
    }
  }

  /**
   * 用模型精炼当前会话标题（页面在首轮发送后旁路调用）。
   *
   * 这是异步旁路：await 模型期间用户可能新建/打开别的会话，因此调用方把
   * 发起时的 sessionId 传进来，写回前必须复核当前会话仍是它 —— 否则丢弃结果，
   * 绝不把 A 会话的标题写到 B 会话上。任何失败都静默降级：send() 已先写入
   * 短兜底标题，标题栏永远有值。
   *
   * @returns 精炼后的短标题；无需精炼 / 失败 / 会话已切换时返回 null
   */
  async refineSessionTitle(userText: string, sessionId: string): Promise<string | null> {
    const refined = await generateSessionTitle(this.gateway, userText);
    if (!refined) return null;
    if (this.history.getCurrentSession()?.sessionId !== sessionId) return null;
    await this.history.setCurrentSessionTitle(refined);
    return refined;
  }

  /** 发送一条用户消息 */
  async send(text: string, options?: SendOptions): Promise<void> {
    console.error('[ChatUseCase.send] 诊断：进入 send()', {
      text, gatewayIsReady: this.gateway.isReady(),
      hasFiles: Boolean(options?.files?.length),
    });
    if (isSlashCommand(text)) {
      console.error('[ChatUseCase.send] 诊断：slash command guard 命中');
      await this.renderHint(SLASH_COMMAND_HINT);
      return;
    }
    if (!this.gateway.isReady()) {
      console.error('[ChatUseCase.send] 诊断：gateway not ready guard 命中');
      await this.renderHint(NOT_READY_HINT);
      return;
    }

    // 每条用户消息推进一次「人工确认闸门」序号：赛事导入的 commit 只接受
    // 预览之后的新一条消息，杜绝模型在同一轮里自问自答把数据写进库。
    beginUserTurn();
    console.error('[ChatUseCase.send] 诊断：通过入口 guard，已调用 beginUserTurn()');

    // 纯附件没有文字时补一句明确问题：不让模型对着图片猜用户要什么。
    const hasFiles = Boolean(options?.files?.length);
    const hasTournamentTable = options?.files?.some((file) => /\.(?:csv|tsv)$/i.test(file.name));
    const userText = (!text.trim() && hasFiles)
      ? (hasTournamentTable
        ? '请识别并导入我附加的赛事对阵表，整理成赛事导入草稿。'
        : '请阅读我附加的文件并说明其内容。')
      : text;

    // 角色在发送这一刻确定，整条消息只走这一条路径。
    // dev「开发」= chat 超集 ∪ 插件工具集：插件集是可选增量，不是说话前提；
    // 装配失败由 buildDevToolKit 降级为 chat 超集，不在 send() 这里整轮拦死。
    const role = getRole(this.roleProvider?.() ?? 'chat');
    const usePlugin = role.agent;
    const remoteMode = role.remote === true;
    const devMode = role.skillDev;
    console.info('[wf-diag] send()', {
      role: role.id, usePlugin, remoteMode, devMode,
      pluginToolKit: this.pluginToolKit !== undefined,
      webTools: this.webTools !== undefined,
      skills: this.skills !== undefined,
      operatorRegistry: this.operatorRegistry !== undefined,
    });

    // 本地附件：宿主在发送瞬间预处理，不劳模型「决定」读取。
    const sessionIdAtStart = options?.sessionId ?? this.history.getCurrentSession()?.sessionId;
    const isInitialSessionActive = (): boolean => !options?.signal?.aborted
      && (!sessionIdAtStart || this.history.getCurrentSession()?.sessionId === sessionIdAtStart);
    const preflight = async <T>(stage: string, action: () => T | Promise<T>): Promise<T> => {
      try {
        return await action();
      } catch (error) {
        console.error(`[ChatUseCase.send] 前置阶段失败：${stage}`, error);
        throw error;
      }
    };
    const local = options?.files?.length
      ? await preflight('prepareLocalFiles', () => prepareLocalFiles(options.files!, options.pdfMode ?? 'text', options.selectPdfPages, options.onPdfProgress))
      : { attachments: [] as ChatAttachment[], notes: [] as string[] };
    // 文件转换可能耗时；期间用户切换会话会 abort 本轮。不得再向新会话页面写入旧消息。
    if (!isInitialSessionActive()) {
      console.warn('[ChatUseCase.send] 前置阶段提前退出：after prepareLocalFiles', { sessionIdAtStart, currentSessionId: this.history.getCurrentSession()?.sessionId, aborted: options?.signal?.aborted });
      return;
    }

    // 用户气泡 + 落盘（附件作为独立字段，不进 content）
    const bubbleText = local.notes.length
      ? `${userText}\n\n[附件提示] ${local.notes.join('；')}`
      : userText;
    const userMessageId = `msg:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    await preflight('renderer.renderMessage(user)', () => this.renderer.renderMessage(
      bubbleText, true, null, null, undefined, undefined, false,
      undefined, undefined, undefined, undefined, undefined, true, userMessageId,
    ));
    if (!isInitialSessionActive()) {
      console.warn('[ChatUseCase.send] 前置阶段提前退出：after renderer.renderMessage(user)', { sessionIdAtStart, currentSessionId: this.history.getCurrentSession()?.sessionId, aborted: options?.signal?.aborted });
      return;
    }
    for (const a of local.attachments) {
      await preflight('renderHint(attachment)', () => this.renderHint(describeAttachment(a)));
      if (!isInitialSessionActive()) {
        console.warn('[ChatUseCase.send] 前置阶段提前退出：after attachment hint', { sessionIdAtStart, currentSessionId: this.history.getCurrentSession()?.sessionId, aborted: options?.signal?.aborted });
        return;
      }
    }
    // 当前会话仍与发送起点一致；沿用历史管理器原有单参数写入契约。
    await preflight('history.addMessage(user)', () => this.history.addMessage({
      messageId: userMessageId,
      role: 'user',
      content: userText,
      ...(local.attachments.length > 0 ? { attachments: local.attachments } : {}),
    }));
    const sessionIdBeforeAdd = sessionIdAtStart;
    if (!isInitialSessionActive()) {
      console.warn('[ChatUseCase.send] 前置阶段提前退出：after history.addMessage(user)', { sessionIdAtStart, currentSessionId: this.history.getCurrentSession()?.sessionId, aborted: options?.signal?.aborted });
      return;
    }
    const turnSessionId = sessionIdBeforeAdd ?? this.history.getCurrentSession()?.sessionId;
    const isSessionVisible = (): boolean => !turnSessionId
      || this.history.getCurrentSession()?.sessionId === turnSessionId;
    const getTurnMessages = (this.history as ChatHistoryManager & {
      getSessionMessages?: (sessionId?: string) => Promise<ReturnType<ChatHistoryManager['getMessages']>>;
    }).getSessionMessages;
    const turnMessages = await preflight('history.getSessionMessages/getMessages', () => typeof getTurnMessages === 'function'
      ? getTurnMessages.call(this.history, turnSessionId)
      : this.history.getMessages());
    if (!isInitialSessionActive()) {
      console.warn('[ChatUseCase.send] 前置阶段提前退出：after history.getSessionMessages/getMessages', { sessionIdAtStart, currentSessionId: this.history.getCurrentSession()?.sessionId, aborted: options?.signal?.aborted });
      return;
    }
    // 首条消息先落一个即时可用的短兜底标题（0 网络请求、不打断对话）。
    // 模型精炼由页面拿到 gateway 后旁路执行，覆盖这里的值。
    if (turnMessages.filter((m) => m.role === 'user').length === 1) {
      if (turnSessionId && this.history.getCurrentSession()?.sessionId !== turnSessionId) {
        await preflight('history.setCurrentSessionTitle(session)', () => this.history.setCurrentSessionTitle(clampTitle(userText), turnSessionId));
      } else {
        await preflight('history.setCurrentSessionTitle(current)', () => this.history.setCurrentSessionTitle(clampTitle(userText)));
      }
    }

    // 非 dev 的 agent 角色缺插件工具集：给明确提示（当前角色表里已无此类角色，
    // 保留以防未来新增）。dev 是 chat 超集 ∪ 插件集，插件集缺失时由
    // buildDevToolKit 降级，仍要进 tool loop 才能拿到 run_workflow 等工具。
    if (usePlugin && !devMode && !this.pluginToolKit) {
      this.renderer.hideTyping();
      await this.renderHint(AGENT_UNAVAILABLE_HINT);
      return;
    }

    // 统一过程块：懒建（只有真的执行了工具、出现 observe 步骤才点亮）。
    // 纯闲聊、plugin 角色纯问答都不会挂空壳。
    const traceTitle = remoteMode ? REMOTE_TRACE_TITLE : usePlugin ? PLUGIN_TRACE_TITLE : WEB_TRACE_TITLE;
    let realtime = false;
    let started = false;
    let beginAttempted = false;
    // 过程块成败按「任一步失败」累计，而不是最后一步的 ok：
    // 工具失败后通常还会追加一条成功的 final 步，用最后一步会把失败状态洗掉。
    // 与 AssistantRenderer.renderPluginTrace 的 failed === 0 口径保持一致。
    let traceFailed = false;
    let responseCancelled = false;
    let taskUpgradeRequested = false;
    const hasRealtimeRenderer = Boolean(
      this.renderer.beginPluginTrace && this.renderer.appendPluginTraceStep,
    );

    const ensureStarted = (): boolean => {
      if (started || beginAttempted || !hasRealtimeRenderer) return started;
      beginAttempted = true;
      try {
        realtime = this.renderer.beginPluginTrace!(traceTitle, () => { taskUpgradeRequested = true; }) === true;
        started = realtime;
      } catch { /* 纯展示，吞掉 */ }
      return started;
    };

    const isTurnActive = (): boolean => !options?.signal?.aborted && isSessionVisible();
    const onTrace = hasRealtimeRenderer
      ? (step: PluginTraceStep): void => {
          if (!isTurnActive()) return;
          if (step.phase !== 'observe' && !started) return;
          if (!ensureStarted()) return;
          try {
            if (step.status === 'running') {
              this.renderer.appendPluginTraceStep!(step);
            } else if (step.phase === 'observe' && this.renderer.updateLastPluginTraceStep) {
              this.renderer.updateLastPluginTraceStep(step);
            } else {
              this.renderer.appendPluginTraceStep!(step);
            }
            if (!step.ok) traceFailed = true;
          } catch { /* ignore */ }
        }
      : undefined;

    this.renderer.showTyping();
    const outputService = this.kvKit?.outputService;
    const supportsOutputProgress = typeof outputService?.setProgressListener === 'function';
    let latestOutputProgress: { taskId: string; filename: string; characters: number; status: 'writing' | 'completed' } | undefined;
    if (supportsOutputProgress) outputService.setProgressListener((progress) => {
      if (!isTurnActive()) return;
      latestOutputProgress = progress;
      const count = progress.characters.toLocaleString('zh-CN');
      const label = progress.status === 'completed'
        ? `文件已生成 · ${progress.filename} · ${count} 字`
        : `正在生成 ${progress.filename} · ${count} 字`;
      this.renderer.showOutputProgress?.(label);
    });
    let streamStarted = false;
    let streamedText = '';
    const canStream = Boolean(
      this.renderer.beginStreamingMessage
      && this.renderer.appendStreamingMessage
      && this.renderer.finishStreamingMessage,
    );
    const onText = canStream
      ? (delta: string): void => {
          if (!delta || !isTurnActive()) return;
          if (!streamStarted) {
            this.renderer.hideTyping();
            try { streamStarted = this.renderer.beginStreamingMessage?.() === true; } catch { streamStarted = false; }
            if (!streamStarted) {
              this.renderer.showTyping();
              return;
            }
          }
          streamedText += delta;
          try { this.renderer.appendStreamingMessage?.(delta); } catch { /* 纯展示回调不能中断模型 */ }
        }
      : undefined;
    const onToolCallProgress = (name: string, argumentsSoFar: string): void => {
      if (!isTurnActive()) return;
      if (name !== 'output_append' || !latestOutputProgress || latestOutputProgress.status !== 'writing') return;
      const taskId = readPartialJsonStringField(argumentsSoFar, 'taskId');
      if (taskId !== latestOutputProgress.taskId) return;
      const content = readPartialJsonStringField(argumentsSoFar, 'content');
      if (content === null) return;
      const characters = latestOutputProgress.characters + Array.from(content).length;
      const count = characters.toLocaleString('zh-CN');
      this.renderer.showOutputProgress?.(`正在生成 ${latestOutputProgress.filename} · ${count} 字`);
    };
    const onTextReset = (): void => {
      if (!isTurnActive() || !streamStarted) return;
      try { this.renderer.resetStreamingMessage?.(); } catch { /* ignore */ }
      streamStarted = false;
      streamedText = '';
      this.renderer.showTyping();
    };
    try {
      // 不再自动压缩或裁剪历史。真实上下文容量由模型端点判断；
      // 端点报告超限时不做缩窗重试，直接提示用户新建会话。
      const result = await this.runTurn(
        usePlugin, devMode, remoteMode, local.attachments.length > 0,
        onTrace, onText, onTextReset, onToolCallProgress, turnSessionId, options?.signal,
        () => taskUpgradeRequested,
      );
      if (!isTurnActive()) return;
      // 工具这一轮读到的资源落进用户消息，下一轮追问能重放。
      // 用 duck typing 兼容旧实现 / 测试替身：没有该方法就跳过，不抛错。
      if (result.attachments.length) {
        const append = (this.history as {
          appendAttachmentsToLastUser?: (a: ChatAttachment[], sessionId?: string) => Promise<void>;
        }).appendAttachmentsToLastUser;
        if (typeof append === 'function') {
          if (turnSessionId && this.history.getCurrentSession()?.sessionId !== turnSessionId) {
            await append.call(this.history, result.attachments, turnSessionId);
          } else {
            await append.call(this.history, result.attachments);
          }
          if (!isTurnActive()) return;
        }
      }
      if (!isTurnActive()) return;
      this.renderer.hideTyping();

      // 兜底：渲染器不支持实时、或 begin 返回 false → 结束后一次性全量渲染。
      // 与懒建一致：只有真的执行过工具（存在 observe）才渲染。
      const hasObserved = result.trace.some((s) => s.phase === 'observe');
      if (!realtime && hasObserved && this.renderer.renderPluginTrace) {
        try { await this.renderer.renderPluginTrace(result.trace, traceTitle); } catch { /* ignore */ }
      }
      if (!isTurnActive()) return;

      // 安全边界：所有回复无条件转义+截断（旧实现只在装了插件系统时转义，
      // 那个缺口在这里堵上）。
      const safe = safeReply(result.reply);
      if (!safe.trim()) {
        if (streamStarted) {
          try { this.renderer.resetStreamingMessage?.(); } catch { /* ignore */ }
          streamStarted = false;
        }
        if (isTurnActive()) await this.renderHint('模型没有返回内容，请稍后重试或更换模型。');
        return;
      }
      // 宿主注入链接：不经过模型回复文本，直接走渲染器的 actionUrl 通道。
      // 这样历史里没有任何链接文本可供下一轮模型「照抄改字」，从根上消除
      // 「第一次对、第二次换条件就错」的多轮退化。
      const link = result.actionLink;
      // 宿主结构化展示块：数据旁路，走独立渲染参数，绝不塞进回复文本。
      // 只在真的有展示块时才补第 11 参；普通回复逐字保持旧版 7 参调用形状，
      // 既有 toHaveBeenLastCalledWith 断言与无技能装配路径零变化。
      const display = result.displayMarkdown;
      // 历史里只有干净的 user/assistant 文本 + 结构化字段，trace 与 tool 消息永远不进来；
      // 展示块与 content 分栏，刷新后可回放，但 buildConversationMessages 不会读它。
      const assistantMessageId = `msg:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
      const assistantMessage = {
        messageId: assistantMessageId,
        role: 'assistant' as const, content: safe,
        ...(link ? { actionUrl: link.url, actionText: link.label } : {}),
        ...(display ? { displayMarkdown: display } : {}),
        ...(result.assistantAttachments?.length ? { attachments: result.assistantAttachments } : {}),
      };
      const savedAssistantMessage = turnSessionId && this.history.getCurrentSession()?.sessionId !== turnSessionId
        ? await this.history.addMessage(assistantMessage, turnSessionId)
        : await this.history.addMessage(assistantMessage);
      if (!isTurnActive()) return;
      const assistantTimestamp = savedAssistantMessage?.timestamp;
      if (streamStarted && this.renderer.finishStreamingMessage) {
        await this.renderer.finishStreamingMessage(
          safe, link?.url, link?.label, display, result.assistantAttachments,
          assistantTimestamp, assistantMessageId,
        );
        streamStarted = false;
      } else if (display) {
        await this.renderer.renderMessage(
          safe, false, null, null,
          link?.url, link?.label,
          true, undefined, assistantTimestamp, undefined, display, result.assistantAttachments,
          true, assistantMessageId,
        );
      } else {
        await this.renderer.renderMessage(
          safe, false, null, null,
          link?.url, link?.label,
          true, undefined, assistantTimestamp, undefined, undefined, result.assistantAttachments,
          true, assistantMessageId,
        );
      }
    } catch (error) {
      console.error('[ChatUseCase.send] 捕获异常（进入 catch）', error);
      if (isSessionVisible()) this.renderer.hideTyping();
      if (options?.signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
        responseCancelled = true;
        if (streamStarted && streamedText.trim()) {
          const sessionVisible = isSessionVisible();
          const stoppedReply = `${safeReply(streamedText)}\n\n*（本次响应已结束）*`;
          const assistantMessageId = `msg:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
          try {
            // 切换会话触发取消时，也把已生成的部分回复写回原会话；但绝不渲染到新会话。
            const saved = !sessionVisible && turnSessionId
              ? await this.history.addMessage({ messageId: assistantMessageId, role: 'assistant', content: stoppedReply }, turnSessionId)
              : await this.history.addMessage({ messageId: assistantMessageId, role: 'assistant', content: stoppedReply });
            if (isSessionVisible() && this.renderer.finishStreamingMessage) {
              await this.renderer.finishStreamingMessage(stoppedReply, undefined, undefined, undefined, undefined, saved?.timestamp, assistantMessageId);
            }
          } catch {
            // 历史写入失败时只在原会话仍可见的情况下结束流式气泡。
            if (isSessionVisible() && this.renderer.finishStreamingMessage) {
              try { await this.renderer.finishStreamingMessage(stoppedReply, undefined, undefined, undefined, undefined, undefined, assistantMessageId); } catch { /* preserve stop state */ }
            }
          }
          streamStarted = false;
        }
        return;
      }
      if (streamStarted && streamedText.trim() && this.renderer.finishStreamingMessage) {
        try { await this.renderer.finishStreamingMessage(safeReply(streamedText)); } catch { /* preserve original error */ }
        streamStarted = false;
      }
      if (!isTurnActive()) return;
      traceFailed = true;
      const message = error instanceof Error ? error.message : String(error);
      await this.renderHint(message === CONTEXT_CAPACITY_NOTICE || isContextOverflowError(error)
        ? CONTEXT_CAPACITY_NOTICE
        : `❌ 对话失败：${message}`);
    } finally {
      if (supportsOutputProgress) outputService.setProgressListener(undefined);
      if (isSessionVisible()) this.renderer.hideOutputProgress?.();
      // 实时块统一收尾：标题定稿、折叠回去；异常路径也不会一直挂「进行中…」
      if (isSessionVisible() && realtime && started && this.renderer.finishPluginTrace) {
        try {
          if (responseCancelled) this.renderer.finishPluginTrace(!traceFailed, true);
          else this.renderer.finishPluginTrace(!traceFailed);
        } catch { /* ignore */ }
      }
    }
  }

  /**
   * 按角色选一套工具集，跑同一个 runToolLoop。
   * buildConversationMessages 已保留完整历史；loop 内部追加的 tool_calls /
   * tool 观察只在内存里，不落会话历史。
   */
  private async runTurn(
    usePlugin: boolean,
    devMode: boolean,
    remoteMode: boolean,
    hasLocalAttachments: boolean,
    onTrace?: (step: PluginTraceStep) => void,
    onText?: (delta: string) => void,
    onTextReset?: () => void,
    onToolCallProgress?: (name: string, argumentsSoFar: string) => void,
    turnSessionId?: string,
    signal?: AbortSignal,
    isTaskUpgradeRequested?: () => boolean,
  ): Promise<ToolLoopResult> {
    const getSessionMessages = (this.history as ChatHistoryManager & {
      getSessionMessages?: (sessionId?: string) => Promise<ReturnType<ChatHistoryManager['getMessages']>>;
    }).getSessionMessages;
    const currentHistory = typeof getSessionMessages === 'function'
      ? await getSessionMessages.call(this.history, turnSessionId)
      : this.history.getMessages();
    const resolveHistory = (this.history as ChatHistoryManager & {
      resolveAttachmentsForModel?: (messageIndexes?: readonly number[], sessionId?: string) => Promise<ReturnType<ChatHistoryManager['getMessages']>>;
    }).resolveAttachmentsForModel;
    const history = typeof resolveHistory === 'function'
      ? await resolveHistory.call(this.history, undefined, turnSessionId)
      : currentHistory;
    const messages: ModelMessage[] = buildConversationMessages(
      history as Parameters<typeof buildConversationMessages>[0],
    );
    if (turnSessionId && this.loadSessionMemoryContext) {
      const memoryContext = await this.loadSessionMemoryContext(turnSessionId);
      if (memoryContext.trim()) {
        messages.splice(1, 0, {
          role: 'system',
          content: getActivePromptManager().render('memory.session.context', { memoryContext }),
        });
      }
    }
    const readCurrentTaskPlan = async (): Promise<TaskPlan | null> => {
      const reader = (this.history as ChatHistoryManager & { getCurrentTaskPlan?: (sessionId?: string) => Promise<TaskPlan | null> }).getCurrentTaskPlan;
      return typeof reader === 'function' ? reader.call(this.history, turnSessionId) : null;
    };
    const currentTaskPlan = await readCurrentTaskPlan();
    const readSessionTaskPlans = (this.history as ChatHistoryManager & {
      getSessionTaskPlans?: (sessionId: string) => Promise<TaskPlan[]>;
    }).getSessionTaskPlans;
    if (turnSessionId && typeof readSessionTaskPlans === 'function') {
      const boundPlans = await readSessionTaskPlans.call(this.history, turnSessionId);
      const resourceContext = buildTaskResourcesContext(boundPlans);
      if (resourceContext.trim()) messages.splice(1, 0, { role: 'system', content: resourceContext });
    }
    // 任务是否进入本轮上下文，只看当前会话的显式绑定；新会话不会因用户说“继续”而自动接管。
    // readCurrentTaskPlan 已按当前会话绑定过滤；只要返回任务，就表示用户已将其附加到本会话。
    const belongsToCurrentSession = Boolean(turnSessionId && currentTaskPlan);
    const resumeCurrentTask = isResumableTaskPlan(currentTaskPlan) && belongsToCurrentSession;
    let taskPlan = resumeCurrentTask ? currentTaskPlan : null;
    if (taskPlan?.status === 'failed') {
      const setStatus = (this.history as ChatHistoryManager & { setCurrentTaskPlanStatus?: (status: TaskPlan['status'], sessionId?: string) => Promise<TaskPlan | null> }).setCurrentTaskPlanStatus;
      if (typeof setStatus === 'function') taskPlan = await setStatus.call(this.history, 'running', turnSessionId) ?? taskPlan;
    }
    if (taskPlan) {
      // 本轮已明确绑定并恢复当前任务：过程块应显示已升级状态，而不是再次邀请升级。
      onTrace?.({
        source: (usePlugin || remoteMode) ? 'plugin' : 'web', attempt: 1, phase: 'observe', ok: true,
        detail: '已经处于任务模式，正在恢复当前任务',
      });
      this.renderer.setPluginTraceTaskMode?.();
    }

    // chat 角色没装网络工具依赖时退回单次纯文本调用（精简装配场景）。
    // 保留 options.jsonMode=false，与既有配置口径一致。
    if (!usePlugin && !remoteMode && !this.webTools) {
      // 纯文本降级分支：错误本来就冒泡到 send() 的失败提示 / 上下文超限提示，
      // 上下文超限错误由 send() 统一转换为新建会话提示。
      const result = await this.gateway.execute({
        task: 'chat.reply',
        messages,
        options: { jsonMode: false },
        ...(onText ? { onText } : {}),
        ...(signal ? { signal } : {}),
      });
      if (signal?.aborted) throw new DOMException('当前响应已结束', 'AbortError');
      return {
        reply: result.text, trace: [], attachments: [], assistantAttachments: [], turns: 1, exhausted: false,
      };
    }

    // chat 角色：基础 web 工具恒定挂载；装了技能系统时，先由 LLM 路由理解本轮意图
    // 给出技能 id，再经 selectSkills 硬门槛筛出可用配方，只把原语追加进 tools[]。
    // 路由失败 / 无需技能时返回空激活，正常对话继续，零额外工具。
    // chat 角色：技能系统与本地数据层只要装了任一个，就走拼装路径。
    // 两者都没装才逐字返回基础 web kit（保持旧行为、零额外 token）。
    // dev「开发」角色 = chat 超集 ∪ 插件工具集：两条开发链在同一会话里完成。
    // 其余分支沿用旧行为（chat 走 chat 超集，精简装配走基础 web kit）。
    let kit: ToolKit;
    if (usePlugin && devMode) {
      kit = await this.buildDevToolKit(messages, hasLocalAttachments, onTrace, turnSessionId, signal);
    } else if (remoteMode) {
      kit = await this.buildRemoteToolKit(messages, hasLocalAttachments, onTrace, turnSessionId, signal);
    } else if (usePlugin) {
      kit = this.pluginToolKit!;
    } else if (this.skills || this.kvKit || this.captureDeps || this.webTools) {
      // chat 工具统一由 buildChatToolKit 拼装：基础网络、任务计划、技能、kv 与采集工具。
      kit = await this.buildChatToolKit(messages, hasLocalAttachments, devMode, onTrace, turnSessionId, signal);
    } else {
      kit = createWebToolKit(this.webTools!);
    }
    // files 帮助只开放当前工具集尚未因技能显式启用的 PDF / 图片工具。
    const fileTools = [WEB_READ_PDF_TOOL, WEB_READ_IMAGE_TOOL].filter((tool) =>
      Boolean(kit.executors[tool.name]) && !kit.tools.some((existing) => existing.name === tool.name));
    const browserTools = [BROWSER_CAPTURE_TOOL, BROWSER_CAPTURE_READ_TOOL, BROWSER_CAPTURE_LIST_TOOL].filter((tool) =>
      Boolean(kit.executors[tool.name]) && !kit.tools.some((existing) => existing.name === tool.name));

    // 模块工具默认不暴露给模型；help(module) 返回规则后，才在下一次模型请求开放。
    const taskPlans = createTaskPlanToolKit(this.history, turnSessionId);
    const taskResources = await createTaskResourceToolKit(this.history, turnSessionId);
    const sessionMemoryTools = turnSessionId && this.createSessionMemoryToolKit
      ? this.createSessionMemoryToolKit(turnSessionId)
      : this.memoryToolKit;
    let githubKit: ToolKit | undefined;
    try {
      githubKit = await this.githubToolKitProvider?.();
    } catch (error) {
      console.warn('[github] 工具装配失败：', error instanceof Error ? error.message : String(error));
    }
    const helpKit = createHelpToolKit({
      task: {
        content: getPromptText('module.task.help'),
        tools: [...taskPlans.tools, ...taskResources.tools],
      },
      memory: {
        content: getPromptText('module.memory.help'),
        tools: sessionMemoryTools?.tools ?? [],
      },
      files: {
        content: getPromptText('module.files.help'),
        tools: fileTools,
      },
      browser: {
        content: getPromptText('browser.capture.system'),
        tools: browserTools,
      },
      ...(githubKit ? {
        github: {
          content: getPromptText('module.github.help'),
          tools: githubKit.tools,
        },
      } : {}),
      ...(kit.helpModules ?? {}),
    });
    kit = {
      ...kit,
      tools: [...kit.tools, ...helpKit.tools.filter((tool) => !kit.tools.some((item) => item.name === tool.name))],
      executors: {
        ...kit.executors,
        ...taskPlans.executors,
        ...taskResources.executors,
        ...(sessionMemoryTools?.executors ?? {}),
        ...(githubKit?.executors ?? {}),
        ...helpKit.executors,
      },
    };
    const source: PluginTraceStep['source'] = (usePlugin || remoteMode) ? 'plugin' : 'web';
    console.info('[wf-diag] runTurn() final kit -> ToolLoop', {
      source, usePlugin, remoteMode, devMode,
      toolCount: kit.tools.length,
      tools: kit.tools.map((t) => t.name),
      hasRunWorkflow: kit.tools.some((t) => t.name === 'run_workflow'),
      systemPromptType: typeof kit.systemPrompt,
    });

    const guardedExecutors: Record<string, ToolExecutor> = {};
    // 本轮绑定任务身份。新任务创建后更新为新身份；旧轮次的迟到工具调用会被拒绝。
    let turnTaskId: string | null = taskPlan?.id ?? null;
    const observedTaskId = currentTaskPlan?.id ?? null;
    let taskCreatedThisTurn = false;
    for (const [name, execute] of Object.entries(kit.executors)) {
      guardedExecutors[name] = async (argsJson) => {
        const current = await readCurrentTaskPlan();
        if (turnTaskId && current?.id !== turnTaskId) {
          return { observation: '当前任务已被新任务替换，本次旧任务工具调用已停止。', ok: false, detail: '任务已被替换' };
        }
        if (!turnTaskId && (current?.id ?? null) !== observedTaskId && current && isResumableTaskPlan(current)
          && ['task_plan_step_update'].includes(name)) {
          return { observation: '本轮执行期间已有新任务启动，旧请求的后续工具调用已停止。', ok: false, detail: '执行期间出现新任务' };
        }
        if (turnTaskId && current?.id === turnTaskId && current.status !== 'running'
          && ['task_plan_step_update'].includes(name)) {
          return { observation: `当前任务状态为 ${current.status}，本轮执行已停止。`, ok: false, detail: '当前任务不再运行' };
        }
        if (name === 'task_plan_save' && taskCreatedThisTurn) {
          return { observation: '本轮已经创建了新任务，不要重复创建；请继续执行当前任务或汇报结果。', ok: false, detail: '本轮重复创建任务已拦截' };
        }
        if (name === 'task_plan_step_update' && (!turnTaskId || current?.id !== turnTaskId || current.status !== 'running')) {
          return { observation: '当前没有与本轮匹配的运行中任务，步骤更新已拒绝。', ok: false, detail: '没有匹配的当前任务' };
        }
        const outcome = await execute(argsJson);
        if (name === 'task_plan_save' && outcome.ok) {
          const created = await readCurrentTaskPlan();
          turnTaskId = created?.id ?? null;
          taskCreatedThisTurn = true;
        }
        return outcome;
      };
    }

    if (signal?.aborted) throw new DOMException('当前响应已结束', 'AbortError');
    const result = await runToolLoop(
      {
        gateway: this.gateway,
        tools: kit.tools,
        executors: guardedExecutors,
        // 只有插件工具集带动态 system；chat 沿用 messages[0] 的 CONVERSATION_SYSTEM_PROMPT
        ...(kit.systemPrompt ? { systemPrompt: kit.systemPrompt } : {}),
        ...(kit.maxTurns !== undefined ? { maxTurns: kit.maxTurns } : {}),
        // 上下文超限必须冒泡到 send()，统一提示新建会话；绝不缩窗重试。
        rethrow: isContextOverflowError,
        source,
      },
      {
        messages,
        ...(onTrace ? { onTrace } : {}),
        ...(onText ? { onText } : {}),
        ...(onToolCallProgress ? { onToolCallProgress } : {}),
        onToolResult: async (name, _argumentsJson, outcome) => {
          if (!turnTaskId) return;
          const appendEvent = (this.history as ChatHistoryManager & {
            appendTaskExecutionEvent?: (event: { planId: string; toolName: string; success: boolean; detail: string }, sessionId?: string) => Promise<void>;
          }).appendTaskExecutionEvent;
          if (typeof appendEvent === 'function') {
            await appendEvent.call(this.history, { planId: turnTaskId, toolName: name, success: outcome.ok, detail: outcome.detail }, turnSessionId);
          }
        },
        isTaskUpgradeRequested: () => isTaskUpgradeRequested?.() === true,
        onTaskUpgrade: async () => {
          // 宿主只确认用户授权并保留当前上下文；完整计划必须由模型结合上下文生成并通过 task_plan_save 保存。
          const notice = getActivePromptManager().render('chat.task-plan.upgrade-notice', {});
          return notice.trim() || '【宿主通知：用户已明确授权升级为任务】请结合当前对话、已完成的工具结果和剩余工作，先生成完整任务计划并调用 task_plan_save 保存；保存成功后再继续执行，不要重放已完成的工具调用。';
        },
        ...(onTextReset ? { onTextReset } : {}),
        ...(signal ? { signal } : {}),
      },
    );
    const latestTask = await readCurrentTaskPlan();
    const taskWasReplaced = turnTaskId
      ? latestTask?.id !== turnTaskId
      : (latestTask?.id ?? null) !== observedTaskId;
    if (taskWasReplaced) {
      const { actionLink: _actionLink, displayMarkdown: _displayMarkdown, ...safeResult } = result;
      return { ...safeResult, reply: '当前任务已被新任务替换，本轮执行已停止。' };
    }
    return result;
  }

  /**
   * 拼装 chat / skill-dev 角色本轮的工具集：
   * - 基础 web 工具（3 个）恒定挂载，行为与旧版一致；
   * - 命中技能引用的原语按 name 去重后追加（基础工具优先，避免同名执行器被覆盖）；
   * - system 由 buildSkillSystemPrompt 在 CONVERSATION_SYSTEM_PROMPT 之上补本轮技能说明；
   *   闲聊无命中时原样返回基础 kit（无 systemPrompt，模型上下文与旧版逐字相同）。
   * - skill-dev 是闲聊超集：在上面之上再追加 skill_list / skill_write 与一段开发说明，
   *   并始终返回拼接后的完整 system（ToolLoop 的 systemPrompt 是替换制）。
   *
   * 在线清单取用失败不阻塞对话：loadSkills 内部已回落内置，外层再兜一次异常。
   */
  /** 工具集构建交由独立装配模块；技能状态仍由当前用例持有。 */
  private getToolKitDeps() {
    return {
      gateway: this.gateway,
      webTools: this.webTools,
      skills: this.skills,
      kvKit: this.kvKit,
      operatorRegistry: this.operatorRegistry,
      captureDeps: this.captureDeps,
      remoteToolKitProvider: this.remoteToolKitProvider,
      pluginToolKit: this.pluginToolKit,
      getPreviousSkillIds: () => this.previousSkillIds,
      setPreviousSkillIds: (ids: string[]) => { this.previousSkillIds = ids; },
    };
  }

  private buildChatToolKit(
    messages: ModelMessage[], hasNewParts: boolean, devMode: boolean,
    onTrace?: (step: PluginTraceStep) => void, sessionId?: string, signal?: AbortSignal,
  ): Promise<ToolKit> {
    return buildChatToolKit(this.getToolKitDeps(), messages, hasNewParts, devMode, onTrace, sessionId, signal);
  }

  private buildRemoteToolKit(
    messages: ModelMessage[], hasNewParts: boolean,
    onTrace?: (step: PluginTraceStep) => void, sessionId?: string, signal?: AbortSignal,
  ): Promise<ToolKit> {
    return buildRemoteToolKit(this.getToolKitDeps(), messages, hasNewParts, onTrace, sessionId, signal);
  }

  private buildDevToolKit(
    messages: ModelMessage[], hasNewParts: boolean,
    onTrace?: (step: PluginTraceStep) => void, sessionId?: string, signal?: AbortSignal,
  ): Promise<ToolKit> {
    return buildDevToolKit(this.getToolKitDeps(), messages, hasNewParts, onTrace, sessionId, signal);
  }

  /** 提示类消息：只渲染，绝不写历史 */
  private async renderHint(text: string): Promise<void> {
    await this.renderer.renderMessage(
      text, false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false,
    );
  }
}
