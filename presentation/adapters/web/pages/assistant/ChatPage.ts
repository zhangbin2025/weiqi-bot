/**
 * AI 对话页面编排
 * @module presentation/adapters/web/pages/assistant/ChatPage
 *
 * 独立页面 assistant/chat.html 的控制器：
 * 复用功能助手的渲染器、会话存储、凭据与共享 CSS，不引入旧意图/命令体系。
 *
 * 页面由「模型角色」驱动（见 ChatRole）：闲聊、技能开发，以及按需出现的「远程」。
 * 三个角色共用同一个标准 tool-calling loop；「远程」是闲聊超集，只叠加已启用 MCP 服务的工具，
 * 不加载技能开发专用工具集。
 * 角色只决定挂哪套工具与 system，不再按每句话猜意图，也没有两套循环。
 *
 * 角色固化在会话数据里（ChatSessionData.role），历史会话列表显示角色标识，
 * 打开历史会话会恢复它自己的角色。**已有聊天记录的会话角色锁定，不能切换**
 * —— 中途换角色会让同一段历史被两套知识体系解释，上下文会乱套。
 * 插件数据来自独立工件存储，不来自会话历史 —— 新会话、老会话、会话清空后
 * LLM 都能看到并修改插件。装配失败时降级为闲聊能力。
 *
 * 右上角菜单八项：新建会话 / 历史会话 / 导出会话 / 清空会话 / 插件 / 技能 /
 * Token 消耗。Token 面板读本地压缩统计，与会话数据完全独立。
 * 「插件」是人工确认闸门：查看完整源码、复制、启停、删除都由用户显式操作。
 * 「技能」是安装制：在线源只浏览/安装，装进本地库（与自建技能一起列在「我的技能」）
 * 才会被 LLM 调用；可启停/删除/更新/配置技能源。
 */

import { AssistantRenderer } from './AssistantRenderer';
import { ChatHistoryManager, type ChatMessage, type ChatSession } from '../../../../../application/assistant/ChatHistoryManager';
import { IndexedDBChatAttachmentStore } from '../../../../../infrastructure/storage/adapters/web/IndexedDBChatAttachmentStore';
import { FavoriteService } from '../../../../../services/favorite/FavoriteService';
import { IndexedDBAdapter } from '../../../../../infrastructure/storage/adapters/web/IndexedDBAdapter';
import { WebFileExporter } from '../../../../../infrastructure/utils/export/WebFileExporter';
import { WebDialog } from '../../components/Dialog';
import { TokenUsagePanel } from './TokenUsagePanel';
import { tokenUsageStore } from '../../../../../infrastructure/token/TokenUsageStore';
import { installTokenUsageRecorder } from '../../../../../infrastructure/token/installTokenUsageRecorder';
import { ChatUseCase, type LocalFileInput, type SkillDeps } from '../../../../../application/chat/ChatUseCase';
import { createSkillRegistry } from '../../../../../application/skill/SkillRegistry';
import type { SkillPrimitive, SkillRecipe } from '../../../../../application/skill/SkillTypes';
import { createBasicPrimitives } from '../../../../../application/skill/primitives/BasicPrimitives';
import {
  createBrowserCapturePrimitives,
  refreshBrowserCapturePrompt,
  type BrowserCaptureDeps,
} from '../../../../../application/chat/BrowserCapture';
import { AppSnifferProvider } from '../../../../../infrastructure/network/adapters/app/AppSnifferProvider';
import { loadWebProxyOverride } from '../../../../../infrastructure/config/WebProxyOverride';
import { getKvKit } from '../../../../../application/skill/kv/KvKit';
import type { KvKit } from '../../../../../application/skill/kv/KvKit';
import { collectSecretSpecs } from '../../../../../application/skill/SecretSpec';
import {
  createAuthFetchPrimitives, createSecretSpecRegistry,
  SECRET_PROMPT_SCHEME,
} from '../../../../../application/skill/primitives/AuthFetchPrimitives';
import { openSecretPromptDialog } from './SecretPromptDialog';
import {
  PREF_ADD_SCHEME,
  parsePrefAddHref, prefAddUserMessage,
} from './PrefLink';
import { UserSkillStore, type UserSkillEntry } from '../../../../../application/skill/dev/UserSkillStore';
import { isValidResourceId, normalizeResourceId, RESOURCE_ID_HINT } from '../../../../../application/skill/ResourceId';
import { createSkillDevKit } from '../../../../../application/skill/dev/SkillDevTools';
import {
  createDefaultSkillCatalog, type SkillCatalogService,
  type SkillCatalogBrowseResult, type SkillBrowseItem,
  SkillPluginInstaller, skillPluginResourceIds,
  type SkillPluginAction, type SkillPluginPlan,
} from '../../../../../services/skill-catalog/SkillCatalogService';
import { SkillCatalogSources, type SkillSource } from '../../../../../services/skill-catalog/SkillCatalogSources';
import { clampTitle } from '../../../../../application/chat/SessionTitle';
import { PromptManager, setActivePromptManager, type PromptEntry } from '../../../../../application/prompt/PromptManager';
import { applyEnabledPromptPlugins } from '../../../../../application/prompt/PromptPluginService';
import promptBootstrap from '../../../../../application/prompt/bootstrap-prompts.json';
import { refreshConversationPrompts } from '../../../../../application/chat/ConversationPrompt';
import { describeAttachment, type ChatAttachment } from '../../../../../application/chat/ChatAttachment';
import { isChatAttachmentRef, type ChatAttachmentEntry } from '../../../../../application/chat/ChatAttachmentStore';
import { OpenAIModelGateway } from '../../../../../infrastructure/llm/OpenAIModelGateway';
import { loadLLMConfig, DEFAULT_LLM_TIMEOUT_MS } from '../../../../../infrastructure/llm/LLMCredentialStore';
import { RemoteMcpToolKitProvider, REMOTE_MCP_TOKEN_KEY } from '../../../../../infrastructure/mcp/RemoteMcpToolKitProvider';
import { GitHubToolKitProvider, GITHUB_TOKEN_KEY, loadGitHubPluginConfig, saveGitHubPluginConfig } from '../../../../../infrastructure/github/GitHubToolKitProvider';
import { IndexedDBMemoryPlugin } from '../../../../../infrastructure/memory/IndexedDBMemoryPlugin';
import { MemorySessionBindingStore } from '../../../../../infrastructure/memory/MemorySessionBindingStore';
import { createMemoryToolKit } from '../../../../../application/memory/MemoryTools';
import type { MemoryPlugin } from '../../../../../application/memory/MemoryPlugin';
import { loadRemoteMcpConfig, saveRemoteMcpConfig } from '../../../../../application/plugin/RemoteMcpConfig';
import { createPluginSystem, type PluginSystem } from '../../../../../application/plugin/PluginSystem';
import type { PluginArtifactService } from '../../../../../application/plugin/PluginArtifactService';
import { createOperatorRegistry, type OperatorRegistry, type OperatorRegistryDeps } from '../../../../../application/plugin/OperatorRegistry';
import { createHostWorkflowOperators } from '../../../../../application/plugin/HostWorkflowOperators';
import { createWorkflowStorageOperators } from '../../../../../application/plugin/WorkflowStorageOperators';
import type {
  IPluginRuntime, OperatorSpec, PluginArtifact, StepResult,
} from '../../../../../domain/plugin/types';
import { PluginCatalogService } from '../../../../../services/plugin-catalog/PluginCatalogService';
import type {
  CatalogBrowseResult, CatalogEntry, CatalogSource,
} from '../../../../../services/plugin-catalog/PluginCatalogTypes';
import {
  CHAT_ROLES, DEFAULT_ROLE_ID, ROLE_STORAGE_KEY,
  getRole, parseRoleId, type ChatRoleId,
} from '../../../../../application/chat/ChatRole';

/**
 * 扩展资源分类（面板筛选用）—— 纯展示逻辑，内联在本控制器里、不新建模块：
 * 长驻 vite dev 对「新建 .ts」的 import 解析有缓存坑（TOOLS.md 2026-11-17），
 * 改已存在文件则能被 HMR 感知。取值与 weiqi-assets 的
 * scripts/validate.mjs KNOWN_CATEGORIES、两份 registry 的 category 标注三处同步。
 *
 * 标签来源（项目铁律：每个常数都要能说清出处，不拟合、不抄来路不明的值）：
 * 1. 资源清单显式 category —— 人工业务标注，唯一事实源；
 * 2. 缺省按现有稳定字段兜底推导：插件 pointId 是 PLUGIN_SPECS 的注册键，
 *    技能 id 第一段是发布方给资源分组的命名空间（stock.* / puzzle.* …），
 *    映射逐条写在下表里，可复算、可争议；
 * 3. 都推不出 → 「未分类」，绝不把未知资源硬塞进某个类。
 * 纯展示：不参与安装 / 兼容 / 激活判定，也不进 LLM 提示词。
 */
export const EXTENSION_CATEGORIES = [
  '排名', '算子', '提示词', '围棋', '财经', '搜索', '生活', '开发', '未分类',
] as const;
export type ExtensionCategory = (typeof EXTENSION_CATEGORIES)[number];

/** 「全部」哨兵：不是分类，不会出现在资源上；默认筛选值 */
export const CATEGORY_ALL = '__all__' as const;
export type CategoryFilter = ExtensionCategory | typeof CATEGORY_ALL;

/** 插件扩展点 → 中文分类；键 = domain/plugin/types.ts 的 PLUGIN_SPECS 注册键 */
const PLUGIN_POINT_CATEGORY: Readonly<Record<string, ExtensionCategory>> = {
  ranking: '排名',
  'workflow-operator': '算子',
  prompt: '提示词',
};
/** 技能 id 第一段 → 中文分类；键 = weiqi-assets 官方清单实际出现的命名空间 */
const SKILL_NS_CATEGORY: Readonly<Record<string, ExtensionCategory>> = {
  puzzle: '围棋', play: '围棋', player: '围棋',
  stock: '财经',
  weather: '生活', user: '生活', calendar: '生活',
  tavily: '搜索', search: '搜索',
  admin: '开发',
};

/** 显式 category 归一：去空白、必须落在白名单，否则当没写（走兜底） */
export function normalizeCategory(raw: unknown): ExtensionCategory | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return (EXTENSION_CATEGORIES as readonly string[]).includes(trimmed)
    ? trimmed as ExtensionCategory
    : undefined;
}
/** 插件：优先清单标注，缺省按 pointId 推导 */
export function pluginCategory(pointId: string | undefined, explicit?: string): ExtensionCategory {
  const declared = normalizeCategory(explicit);
  if (declared !== undefined) return declared;
  if (pointId !== undefined) {
    const derived = PLUGIN_POINT_CATEGORY[pointId];
    if (derived !== undefined) return derived;
  }
  return '未分类';
}
/** 技能：优先清单标注，缺省按 id 第一段（命名空间）推导 */
export function skillCategory(id: string, explicit?: string): ExtensionCategory {
  const declared = normalizeCategory(explicit);
  if (declared !== undefined) return declared;
  const ns = id.split('.')[0] ?? '';
  return SKILL_NS_CATEGORY[ns] ?? '未分类';
}

/** 普通长文本的自动附件阈值；表格粘贴不受此阈值限制。 */
export const LARGE_INPUT_TEXT_THRESHOLD = 1_000;

export type PastedTableFormat = 'csv' | 'tsv';

/**
 * 识别剪贴板中的规则表格：列数一致且至少两列，并要求表头含常见字段名，
 * 或至少三行数据。CSV 引号内的逗号不计作分隔符。
 */
export function detectPastedTableFormat(value: string): PastedTableFormat | null {
  const lines = value.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length < 2) return null;
  const headerPattern = /姓名|棋手|黑方|白方|执黑|执白|黑棋|白棋|对手|对阵|台次|桌号|轮次|组别|积分|大分|排名|编号|棋号|player|black|white|round|board|table|score|name/i;
  const hasHeader = headerPattern.test(lines[0]!);
  const countFields = (line: string, delimiter: string): number => {
    let count = 1;
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i]!;
      if (char === '"') {
        if (quoted && line[i + 1] === '"') i++;
        else quoted = !quoted;
      } else if (char === delimiter && !quoted) count++;
    }
    return count;
  };
  for (const [delimiter, format] of [[ '\t', 'tsv' ], [ ',', 'csv' ]] as const) {
    const counts = lines.map((line) => countFields(line, delimiter));
    if (counts[0]! >= 2 && counts.every((count) => count === counts[0]) && (hasHeader || lines.length >= 3)) {
      return format;
    }
  }
  return null;
}

/** 与功能助手 'chat-session' 隔离，导出/清空天然只覆盖对话页会话 */
const CHAT_CATEGORY = 'chat-conversation';
const LAST_SESSION_KEY = 'chat:lastSessionId';
const DB_NAME = 'weiqi-assistant';
const DB_STORE = 'favorites';

/** 面板操作后的定位目标：按卡片 data-panel-key 找回刚操作的条目。
 *  enableHint 为真时，额外在列表顶部插一条「需手动启用」的醒目提示（仅插件新装）。 */
interface PanelFocus {
  key: string;
  enableHint?: boolean;
  revealCategory?: CategoryFilter;
}

export class ChatPage {
  private readonly renderer = new AssistantRenderer();
  private readonly dialog = new WebDialog();
  /** Token 消耗面板：与插件/技能面板共用同一个单例 WebDialog */
  private readonly tokenPanel = new TokenUsagePanel(this.dialog, tokenUsageStore);
  private readonly exporter = new WebFileExporter();
  private history!: ChatHistoryManager;
  private useCase!: ChatUseCase;
  /** 全局提示词登记中心；独立于会话持久化，宿主 UI 只读展示。 */
  private promptManager!: PromptManager;
  private plugin: PluginSystem | undefined;
  /** 在线插件平台：复用同一套工件服务与沙箱运行时，装配失败时降级为不可用 */
  private catalog: PluginCatalogService | undefined;
  /** 插件面板当前标签页；默认本地插件。安装/更新操作后强制切回 local */
  private pluginPanelTab: 'local' | 'online' | 'builtin' = 'local';
  /** 插件面板分类筛选（本地/在线标签共用）；默认「全部」不筛选 */
  private pluginCategoryFilter: CategoryFilter = CATEGORY_ALL;
  /** 一次性操作反馈，随下一次面板渲染出现后清空 */
  private pluginPanelFlash: { text: string; error: boolean } | undefined;
  /** 操作后要定位回本地库里的条目；新装插件带 enableHint 提示手动启用 */
  private pluginPanelFocus: PanelFocus | undefined;
  /** 面板刷新序号：异步 list() 期间用户可能关掉/重开面板，旧结果必须丢弃 */
  private pluginPanelSeq = 0;
  /** 技能编排服务：loadSkills / browse / 源管理 / 自建技能库共用同一实例 */
  private skillCatalog: SkillCatalogService | undefined;
  /** 技能依赖插件编排：装技能前 plan() 只读推导、确认后 apply() 安装并启用依赖插件 */
  private skillPluginInstaller: SkillPluginInstaller | undefined;
  /** 宿主原语注册表：面板标注「在线技能引用了没有的原语」时复用 */
  private skillPrimitives: ReadonlyMap<string, SkillPrimitive> | undefined;
  /** 本地数据层：凭据弹框与 http_fetch_auth 共用同一 service 实例 */
  private kvKit: KvKit | undefined;
  /** 通用远程 MCP 连接；只在「远程」角色中提供工具。 */
  private remoteToolKitProvider: RemoteMcpToolKitProvider | undefined;
  /** 通用 GitHub 插件；启用后所有角色均可通过 help(github) 按需使用。 */
  private githubToolKitProvider: GitHubToolKitProvider | undefined;
  /** 默认纯前端记忆插件；内容仅按用户指令读写。 */
  private memoryPlugin: MemoryPlugin | undefined;
  private memoryBindings: MemorySessionBindingStore | undefined;
  private memoryToolKit: ReturnType<typeof createMemoryToolKit> | undefined;
  /** 记忆弹层异步推荐序号，防止旧会话的推荐结果覆盖新弹层。 */
  private memoryPanelSeq = 0;
  /** 任务资源弹层异步刷新序号。 */
  private taskPanelSeq = 0;
  /** 只有插件已启用且远程服务连接验证成功时，才向角色列表公开「远程」。 */
  private remoteAvailable = false;
  /**
   * 阶段二：宿主统一算子表（ChatUseCase 第 10 参）。
   * createOperatorRegistry 是 async，且插件启停/安装会改变「已启用工件」集合，
   * 故用一个**稳定代理**注入用例：holder 里放当前真实 registry，refreshOperatorRegistry()
   * 重建后替换 holder.item，代理本身不变（用例持有的引用永远有效、不会挂空）。
   * 装配期 await 一次拿到初值；插件启停/删除/安装后调 refresh 刷新。
   */
  private operatorRegistryHolder: { item: OperatorRegistry | undefined } = { item: undefined };
  private operatorRegistry: OperatorRegistry | undefined;
  /** 插件启停/删除/安装后重建算子表快照（init 内赋值为 async 函数） */
  private refreshOperatorRegistry: () => Promise<void> = async () => { /* init 内覆盖 */ };
  /** 配方声明的凭据规格表：每轮由 loadSkills 用已启用配方刷新，模型无法写入 */
  private secretSpecs: ReturnType<typeof createSecretSpecRegistry> | undefined;
  /** 技能面板当前标签页；默认「我的技能」。安装/更新操作后强制切回 local */
  private skillPanelTab: 'local' | 'online' = 'local';
  /** 技能面板分类筛选（本地/在线标签共用）；默认「全部」不筛选 */
  private skillCategoryFilter: CategoryFilter = CATEGORY_ALL;
  private skillPanelFlash: { text: string; error: boolean } | undefined;
  /** 技能操作后要定位回本地库里的条目（按 recipe.id） */
  private skillPanelFocus: PanelFocus | undefined;
  private skillPanelSeq = 0;
  /** 当前会话的模型角色。角色绑定会话，切换角色会新建会话。 */
  private currentRole: ChatRoleId = DEFAULT_ROLE_ID;
  /** 待发送的本地附件（发送瞬间清空；不进 DOM 的 base64） */
  private pendingFiles: LocalFileInput[] = [];
  /** 当前消息响应控制器；存在时发送按钮切换为「结束」。 */
  private activeResponseController: AbortController | null = null;

  constructor() {
    // 在任何消息可能被渲染前注册附件下载处理器；首次生成附件与历史回放
    // 必须使用同一条导出路径（尤其是 Android 的 file:save / SAF 桥接）。
    this.renderer.setAttachmentDownloadHandler((blob, filename) => this.downloadAttachment('', blob, filename));
  }

  /** 入口注入：proxyUrl 由 vite 域的 chat.ts 算好（三端分流），此处只接收 */
  async init(options?: { proxyUrl?: string }): Promise<void> {
    // 附件按钮是纯 DOM 行为，必须第一时间可用：后面 IndexedDB / 插件系统 /
    // 会话恢复任何一个 await 卡住或抛错，都不该让用户点 📎 毫无反应。
    this.bindAttachUI();
    // Token 统计旁路装配（幂等）：与功能助手页入口共用同一注册器，
    // 保证「全部 LLM 请求」都被记录；未装配的环境 emit 是空操作。
    installTokenUsageRecorder();

    // 内置提示词随宿主发布；用户插件在插件系统装配后按顺序覆盖。
    this.promptManager = new PromptManager();
    await this.promptManager.initialize(promptBootstrap.prompts.map((prompt) => ({
      ...prompt,
      source: `宿主内置 v${promptBootstrap.version}`,
      version: 1,
      updatedAt: 0,
    } as PromptEntry)));
    setActivePromptManager(this.promptManager);
    refreshConversationPrompts();
    refreshBrowserCapturePrompt();

    const storage = new IndexedDBAdapter<{ id: string; category: string; key: string; createdAt: number }>(
      DB_NAME, DB_STORE,
    );
    await storage.initialize();
    const kvKit = getKvKit();
    this.kvKit = kvKit;
    this.remoteToolKitProvider = new RemoteMcpToolKitProvider(kvKit.service);
    this.githubToolKitProvider = new GitHubToolKitProvider(kvKit.service);
    await this.refreshRemoteAvailability(false);
    const attachmentStore = new IndexedDBChatAttachmentStore();
    await attachmentStore.initialize();
    this.history = new ChatHistoryManager(
      new FavoriteService(storage), CHAT_CATEGORY,
      (sessionId) => kvKit.service.clearSession(sessionId),
      attachmentStore,
    );
    // 默认记忆插件只初始化本地 IndexedDB，不读取记忆内容；内容读取仍由用户指令触发。
    try {
      const memory = new IndexedDBMemoryPlugin();
      await memory.initialize();
      this.memoryPlugin = memory;
      this.memoryBindings = new MemorySessionBindingStore();
      await this.memoryBindings.initialize();
      this.memoryToolKit = createMemoryToolKit(memory);
    } catch (error) {
      console.warn('[memory] 本地记忆插件初始化失败：', error);
      this.memoryPlugin = undefined;
      this.memoryBindings = undefined;
      this.memoryToolKit = undefined;
    }
    this.renderer.setMessageActions({
      onDelete: (role, content, timestamp, messageId) =>
        this.history.deleteMessage(role, content, timestamp, messageId),
    });

    // 插件系统作为「可选能力」装配：装上了也只在 plugin 角色下启用。
    // 任何装配异常都不阻塞对话页：降级为纯聊天是设计内的兜底，不是错误吞掉。
    try {
      this.plugin = await createPluginSystem({
        onArtifactChange: async () => {
          await this.reloadPromptPlugins();
          await this.refreshOperatorRegistry();
        },
      });
      // 在线平台与本地插件共用同一个工件服务 + 沙箱运行时：
      // 安装 = create（写前先 QuickJS 试跑）、更新 = revise，
      // 绝不绕过「默认停用」的人工闸门与 QuickJS 隔离。
      this.catalog = new PluginCatalogService({
        artifacts: this.plugin.artifacts,
        runtime: this.plugin.runtime,
        behaviors: this.plugin.behaviors,
      });
    } catch {
      this.plugin = undefined;
      this.catalog = undefined;
    }
    await this.reloadPromptPlugins();
    // 网络工具依赖：代理地址由入口注入（三端分流，线上只给纯 Web），超时
    // 沿用已配置的 LLM timeoutMs —— 不引入任何新数值。chat 角色才用得到。
    const gateway = this.plugin?.gateway ?? new OpenAIModelGateway();
    // web 工具每次执行都读 /proxy 覆盖值（单一真相源）：入口注入的 proxyUrl
    // 只是没有覆盖值时的兜底，避免在 ChatPage 里固化一份运行期快照。
    const injectedProxyUrl = options?.proxyUrl ?? 'https://api.weiqi.lol';
    const config = loadLLMConfig();
    const webTools = {
      get proxyUrl(): string { return loadWebProxyOverride() ?? injectedProxyUrl; },
      timeoutMs: config?.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS,
    };
    // 通用浏览器内容采集：复用 game.ts 里同款能力探测（AppSnifferProvider 的 WeiqiApp UA 判定），
    // 不引入新的环境判断。纯 Web 得到 undefined → 算子 / 工具 / 系统说明整条不注册。
    // timeoutMs 直接用上面 webTools 的既有配置值，零新增数值。
    const appSniffer = new AppSnifferProvider();
    const captureDeps: BrowserCaptureDeps | undefined = appSniffer.isAvailable()
      ? { sniffer: appSniffer, timeoutMs: webTools.timeoutMs }
      : undefined;
    const capturePrimitives = captureDeps
      ? createBrowserCapturePrimitives(captureDeps)
      : [];
    // 技能是安装制：本地库是唯一生效来源，在线源只浏览/安装，绝不自动叠加。
    // - primitives 是宿主内置且固定的执行器注册表（基础 web 原语 + display 通用展示原语
    //   + 赛事导入两阶段原语），
    //   同时供 selectSkills 挂工具、面板标「缺原语不可装」、SkillCatalogService 安装校验；
    // - 本地技能库 / 在线源管理 / 面板 / 开发工具共用同一批实例；
    // - 装配失败也不阻塞对话页，绝不在运行时加载 / 执行远程 JS。
    const userSkills = new UserSkillStore();
    const skillSources = new SkillCatalogSources();
    // 本地数据层：原语并入宿主注册表（供技能配方引用 / 面板校验），
    // kit 同时交给 ChatUseCase 做 chat 角色的恒定工具注入与 system 说明。
    // 通用凭据规格表：装配期空表，每轮 loadSkills 用「已启用配方」刷新。
    // http_fetch_auth 只按 secretKey 查这里，allowedHosts / header 拼法模型传不进来。
    const secretSpecs = createSecretSpecRegistry();
    this.secretSpecs = secretSpecs;
    await kvKit.outputService.initialize();
    const skillPrimitives = createSkillRegistry([
      ...createBasicPrimitives(webTools),
      ...capturePrimitives,
      ...kvKit.primitives,
      // 通用带凭据直连：模型只给 url + secretKey，域名白名单 / header / 重认证
      // 状态全由配方 secrets 声明，宿主按 secretKey 查表执行。
      ...createAuthFetchPrimitives({
        kv: kvKit.service,
        specs: secretSpecs,
        timeoutMs: webTools.timeoutMs,
      }),
    ]);
    this.skillPrimitives = skillPrimitives;
    this.skillCatalog = createDefaultSkillCatalog({
      users: userSkills, sources: skillSources, primitives: skillPrimitives,
    });
    // 依赖插件编排复用同一批实例：在线插件目录（this.catalog）+ 本地工件服务
    // （this.plugin.artifacts），与「🧩 插件」面板共用，绝不另起一套存储/沙箱。
    // 插件系统装配失败时两者缺省 → 有依赖的技能走 blockers 如实拒绝安装。
    const installerDeps: {
      catalog?: PluginCatalogService;
      artifacts?: PluginArtifactService;
    } = {};
    if (this.catalog !== undefined) installerDeps.catalog = this.catalog;
    if (this.plugin?.artifacts !== undefined) installerDeps.artifacts = this.plugin.artifacts;
    this.skillPluginInstaller = new SkillPluginInstaller(installerDeps);
    const skillDeps: SkillDeps = {
      loadSkills: async () => {
        const recipes = await this.skillCatalog!.loadSkills();
        try {
          this.secretSpecs?.replace(collectSecretSpecs(recipes));
        } catch {
          // 多条配方声明了同名但不一致的凭据：宁可本轮不认任何规格，
          // 也不要静默挑一份把凭据发到不确定的 host。
          this.secretSpecs?.replace([]);
        }
        return recipes;
      },
      primitives: skillPrimitives,
      // 只有「开发」角色会挂这俩工具；闲聊角色完全不接触。
      // operatorNames 是惰性 getter：算子表在本段之后才装配/刷新，闭包每轮再取值。
      devKit: createSkillDevKit({
        users: userSkills,
        primitives: skillPrimitives,
        operatorNames: () => [...(this.operatorRegistryHolder.item?.specs.keys() ?? [])],
      }),
    };

    // 阶段二装配：宿主统一算子表。deps 三件都复用装配根现成实例/工厂：
    // - primitives：createBasicPrimitives(webTools)（上面 skillPrimitives 用的同一份工厂/依赖）；
    // - artifacts：this.plugin.artifacts（createPluginSystem 里 new PluginArtifactService(store)）；
    // - runtime：this.plugin.runtime（QuickJsRuntime，复用 Worker、逐次隔离 QuickJS Context）。
    // 插件系统装配失败（this.plugin === undefined）时，用「内置原语 + 空工件表 + 空运行时」
    // 的降级装配：内置算子照常可用，插件算子天然不注册（runner 会结构化报未注册），
    // 与「装配失败不阻塞对话页」的既有兜底一致，不自造工件/运行时实例。
    const operatorDeps: OperatorRegistryDeps = {
      // workflow 第一通路：browser_capture 作为宿主可信内置算子进算子表，
      // 产出的 structured value 由 WorkflowRunner 连线给下游宿主 JSON / regex 算子与宿主 display。
      // 纯 Web capturePrimitives 为空数组，算子表里天然没有 browser_capture。
      primitives: [
        ...createBasicPrimitives(webTools),
        ...capturePrimitives,
      ],
      hostOperators: [
        ...createHostWorkflowOperators(),
        ...createWorkflowStorageOperators(kvKit.service),
        ...kvKit.outputWorkflowOperators,
      ],
      artifacts: this.plugin?.artifacts ?? {
        // 最小降级桩：只实现 createOperatorRegistry 会调的 listActive()。
        // 类型由结构补齐（PluginArtifactService 的公开面较宽），用 as 收口避免把
        // 整个 service 接口在装配根抄一遍；运行时永远不会用到其它方法。
        listActive: async () => [] as PluginArtifact[],
      } as unknown as PluginArtifactService,
      runtime: this.plugin?.runtime ?? {
        run: (_code: string, _input: unknown, _spec: unknown): Promise<never> => {
          // 没有沙箱运行时就不该有插件算子被注册（listActive 为空）；
          // 万一被调用也明确拒绝，不静默假装执行成功。
          return Promise.reject(new Error('插件系统未装配，无法执行插件算子'));
        },
        dispose: async () => { /* 无运行时可释放 */ },
      } as unknown as IPluginRuntime,
    };
    const rebuildOperatorRegistry = async (): Promise<OperatorRegistry> =>
      createOperatorRegistry(operatorDeps);
    // init 是 async，可以 await 一次拿到初值；失败则降级为「无 workflow 能力」，
    // 绝不让页面装配挂掉（与插件系统装配失败同一口径）。
    try {
      this.operatorRegistryHolder.item = await rebuildOperatorRegistry();
    } catch {
      this.operatorRegistryHolder.item = undefined;
    }
    // 稳定代理：用例持有的是这个对象，holder 可随时被 refresh 替换，引用不挂空。
    // get/run 都委托给 holder.item；未就绪时 get 返回 undefined（runner 会结构化报未注册）。
    const holder = this.operatorRegistryHolder;
    const registryProxy: OperatorRegistry = {
      get specs(): ReadonlyMap<string, OperatorSpec> {
        return holder.item?.specs ?? new Map();
      },
      get: (name: string) => holder.item?.get(name),
      run: (name: string, args: Record<string, unknown>): Promise<StepResult> =>
        holder.item
          ? holder.item.run(name, args)
          : Promise.reject(new Error('算子表未装配')),
    };
    this.operatorRegistry = registryProxy;
    // 供插件启停/删除/安装后刷新已启用工件快照。
    this.refreshOperatorRegistry = async (): Promise<void> => {
      try {
        holder.item = await rebuildOperatorRegistry();
      } catch { /* 刷新失败保留旧表，不打断对话 */ }
    };

    this.useCase = new ChatUseCase(
      gateway,
      this.history,
      this.renderer,
      // plugin 角色只挂插件工具集，与闲聊共用同一个标准 tool-calling loop
      this.plugin?.toolKit,
      // 角色由页面持有，用例只读取、不猜测、不持久化
      () => this.currentRole,
      webTools,
      skillDeps,
      // Skill 本地数据层：域 / 驱动 / 能力均在 createKvKit() 内注册，装配方只传这一句
      kvKit,
      // 阶段二第 10 参：宿主统一算子表（稳定代理）；不传则 workflow 能力整条不挂。
      this.operatorRegistry,
      // 第 11 参：通用内容采集依赖（仅非纯 Web）。纯 Web 传 undefined，工具/说明整条不挂。
      captureDeps,
      // 第 12 参：通用远程 MCP 适配；协议细节只在宿主内处理。
      this.remoteToolKitProvider
        ? () => this.remoteToolKitProvider!.getToolKit()
        : undefined,
      this.memoryToolKit,
      (sessionId) => this.loadBoundMemoryContext(sessionId),
      this.memoryPlugin ? (sessionId) => createMemoryToolKit(this.memoryPlugin!, async (query) => {
        if (!this.memoryBindings) return;
        const entries = await this.memoryPlugin!.listEntries();
        const normalized = query.toLocaleLowerCase();
        const terms = normalized === '*' ? [] : normalized.split(/[\s，,、；;：:。.!！?？]+/).filter(Boolean);
        const matched = entries.filter((entry) => normalized === '*' || terms.some((term) => `${entry.title}\n${entry.content}`.toLocaleLowerCase().includes(term)));
        await this.memoryBindings.bind(sessionId, matched.map((entry) => entry.id));
      }) : undefined,
      this.githubToolKitProvider ? () => this.githubToolKitProvider!.getToolKitIfEnabled() : undefined,
    );

    this.bindUI();
    this.bindLifecycle();
    this.bindSecretPromptLinks();
    this.bindPrefLinks();
    // 先恢复上次会话（它会顺带定下该会话的角色），再刷新角色 UI 与输入状态
    await this.restoreLastSession();
    this.syncRoleUI();
    this.syncReadyState();

    // 深链：无棋谱 Provider 可处理的 URL 会从抓谱页带 ?url= 跳到这里。
    // 先清理参数避免刷新 / 返回时重复发起，再强制新建 chat 角色会话交给 LLM。
    const params = new URLSearchParams(window.location.search);
    const urlTask = params.get('url');
    if (urlTask) {
      params.delete('url');
      const query = params.toString();
      const cleanHref = window.location.pathname
        + (query ? `?${query}` : '')
        + window.location.hash;
      window.history.replaceState(window.history.state, '', cleanHref);
      void this.handleUrlTaskNavigation(urlTask).catch(async (error) => {
        console.error('[ChatPage] URL 读取任务启动失败:', error);
        await this.renderer.renderMessage(
          `无法启动 URL 读取任务：${error instanceof Error ? error.message : String(error)}`,
          false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false,
        );
      });
    }

    // 深链：赛事详情页 ⚙️ 菜单的「管理插件 →」带 ?panel=plugins 进来，
    // 初始化完成后直接打开插件管理面板，用户不用再点一次右上角菜单。
    if (new URLSearchParams(window.location.search).get('panel') === 'plugins') {
      void this.showPluginPanel();
    }
  }

  /**
   * 通用凭据配置链接（secret-prompt:<key>）→ 按 key 查规格 → 打开录入 / 修改弹框。
   *
   * 用 document 事件委托而非给每个 a 标签绑 click ——
   * 回复走 marked + 打字机异步注入 DOM，渲染完成时链接可能还没出现；委托也能
   * 覆盖历史消息恢复里重新渲染出来的旧链接。
   *
   * 弹框保存成功后回灌一条用户消息，走正常 useCase.send() 路径：
   * LLM 在新一轮里重新调 http_fetch_auth，这次宿主能读到凭据直接成功。
   * 用户看到的是自己发出的一条确认消息，不是宿主偷偷替他说话。
   */
  private bindSecretPromptLinks(): void {
    document.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      const link = target?.closest<HTMLAnchorElement>('a[href^="secret-prompt:"]');
      if (!link) return;
      event.preventDefault();
      const key = link.getAttribute('href')?.slice(SECRET_PROMPT_SCHEME.length) ?? '';
      const spec = this.secretSpecs?.get(key);
      if (!spec || !this.kvKit) return;
      openSecretPromptDialog(this.kvKit.service, spec, () => {
        void this.useCase.send('凭据已配置好，请继续刚才的请求。');
      });
    });
  }

  /**
   * 本地偏好写入链接（通用 prefs-add:<domain>:<key>:<value>）→ 回灌一条用户消息交给 LLM。
   *
   * 与 secret-prompt: 的**关键差别**：这里宿主一行存储都不写。prefs 域是
   * readable / model 写，就是设计给「LLM 调用本地存储接口」用的；宿主只负责把
   * 用户点了一下这个事实变成一条正常用户消息，读写由 LLM 按技能配方调 kv_read /
   * kv_write 完成，回执也由 LLM 给。这样模型上下文里始终有这份偏好，不会出现
   * 「宿主偷偷写了，模型下一轮却不知道」的劈叉。
   *
   * 2026-11-19 通用化：宿主**不认识任何业务键名**（weather.watchlist /
   * stock.watchlist 都由配方声明），新增 skill 存偏好只改配方、不改宿主。
   *
   * 用 document 事件委托（同 secret-prompt:）：回复走 marked +
   * 打字机异步注入 DOM，委托也能覆盖历史消息恢复后重新渲染出来的旧链接。
   * 链接只经形状校验，不携带整份待写入结构 / URL / JSON。
   */
  private bindPrefLinks(): void {
    document.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      const href = target?.closest<HTMLAnchorElement>(
        `a[href^="${PREF_ADD_SCHEME}"]`,
      )?.getAttribute('href') ?? null;
      if (!href) return;
      event.preventDefault(); // 本 scheme 一律不交给浏览器导航
      const parsed = parsePrefAddHref(href);
      if (!parsed) return; // 形状不合法：绝不把脏 href 回灌成用户消息
      void this.useCase.send(prefAddUserMessage(parsed));
    });
  }

  /**
   * 对话页是独立多页应用，页面真正卸载时显式终止插件的 QuickJS Worker。
   * 进入 bfcache（event.persisted）时不 dispose —— 返回页面还要继续用同一套插件系统。
   */
  private bindLifecycle(): void {
    window.addEventListener('pagehide', (event) => {
      if (event.persisted) return;
      // dispose() 是异步的；卸载阶段无法 await，显式吞掉 rejection 避免 floating promise。
      void this.plugin?.dispose().catch(() => { /* 卸载阶段不抛 */ });
      void this.memoryPlugin?.dispose().catch(() => { /* 卸载阶段不抛 */ });
      void this.memoryBindings?.dispose().catch(() => { /* 卸载阶段不抛 */ });
      void this.remoteToolKitProvider?.dispose().catch(() => { /* 卸载阶段不抛 */ });
    });
  }

  // ---------- UI 绑定 ----------

  private bindUI(): void {
    this.bindAttachUI();
    document.getElementById('memoryBtn')?.addEventListener('click', () => {
      this.closeAddMessageMenu();
      void this.showMemoryPanel();
    });
    document.getElementById('taskBtn')?.addEventListener('click', () => {
      this.closeAddMessageMenu();
      void this.showTaskPanel();
    });
    const addMessageBtn = document.getElementById('addMessageBtn');
    addMessageBtn?.addEventListener('click', (event) => {
      event.stopPropagation();
      if (this.activeResponseController) {
        this.activeResponseController.abort();
        return;
      }
      // 输入框有内容时按钮为发送态，点击触发发送而非打开附件菜单
      const input = document.getElementById('userInput') as HTMLTextAreaElement | null;
      if (input && input.value.trim()) {
        void this.handleSend();
        return;
      }
      this.toggleAddMessageMenu();
    });
    document.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      if (target && !target.closest('#addMessageMenu') && !target.closest('#addMessageBtn')) this.closeAddMessageMenu();
    });
    const input = document.getElementById('userInput') as HTMLTextAreaElement | null;

    input?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void this.handleSend();
      }
    });
    input?.addEventListener('input', () => this.handleInput(input));
    input?.addEventListener('paste', (event) => this.handlePaste(event as ClipboardEvent, input));
    // 输入框禁用期间无法接收键盘事件，因此在文档级用 Escape 结束当前响应。
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.activeResponseController) {
        event.preventDefault();
        this.activeResponseController.abort();
      }
    });

    // 菜单八项 + 遮罩关闭
    document.getElementById('menuBtn')?.addEventListener('click', () => this.toggleMenu());
    document.getElementById('menuOverlay')?.addEventListener('click', () => this.toggleMenu(false));
    document.getElementById('miNew')?.addEventListener('click', () => void this.newSession());
    document.getElementById('miHistory')?.addEventListener('click', () => void this.showHistory());
    document.getElementById('miExport')?.addEventListener('click', () => void this.exportCurrent());
    document.getElementById('miClear')?.addEventListener('click', () => void this.clearCurrent());
    document.getElementById('miPlugin')?.addEventListener('click', () => void this.showPluginPanel());
    document.getElementById('miPrompts')?.addEventListener('click', () => void this.showPromptPanel());
    document.getElementById('miSkill')?.addEventListener('click', () => void this.showSkillPanel());
    document.getElementById('miToken')?.addEventListener('click', () => {
      this.toggleMenu(false);
      void this.tokenPanel.open();
    });

    // 标题栏角色选择器
    document.getElementById('roleBtn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleRoleMenu();
    });
    // 点页面别处收起角色下拉
    document.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (target && !target.closest('#roleBtn') && !target.closest('#roleMenu')) {
        this.toggleRoleMenu(false);
      }
    });
  }

  /**
   * 供入口在 resolveProxyUrl() 之前调用：App 端的 window.prompt('config:get')
   * 是原生桥接，可能挂起，不能让附件按钮等它回来才可用。幂等。
   */
  bindEarlyUI(): void {
    this.bindAttachUI();
  }

  /**
   * 附件绑定单独抽出、可重复调用（入口 + init 早期 + bindUI 各一次）。
   * 用 onclick / onchange 赋值而非 addEventListener：天然幂等，不会重复绑定。
   */
  private toggleAddMessageMenu(force?: boolean): void {
    const menu = document.getElementById('addMessageMenu');
    const button = document.getElementById('addMessageBtn');
    if (!menu || !button) return;
    const open = force ?? !menu.classList.contains('is-open');
    menu.classList.toggle('is-open', open);
    button.setAttribute('aria-expanded', String(open));
  }

  private closeAddMessageMenu(): void {
    this.toggleAddMessageMenu(false);
  }

  private bindAttachUI(): void {
    const attachBtn = document.getElementById('attachBtn') as HTMLButtonElement | null;
    const attachInput = document.getElementById('attachInput') as HTMLInputElement | null;
    if (attachBtn && attachInput) {
      attachBtn.onclick = () => attachInput.click();
      attachInput.onchange = () => {
        if (attachInput.files) {
          for (const file of Array.from(attachInput.files)) this.pendingFiles.push(file);
        }
        // 允许连续选同一个文件：清空 input 的 value
        attachInput.value = '';
        this.renderAttachPreview();
      };
    }
  }

  /** 大段粘贴内容直接转附件；CSV/TSV 表格无论长度都转为表格附件。 */
  private handlePaste(event: ClipboardEvent, input: HTMLTextAreaElement): void {
    const pasted = event.clipboardData?.getData('text/plain');
    if (!pasted) return;
    const tableFormat = detectPastedTableFormat(pasted);
    if (!tableFormat && Array.from(pasted).length <= LARGE_INPUT_TEXT_THRESHOLD) return;
    event.preventDefault();
    const extension = tableFormat ?? 'txt';
    const mimeType = tableFormat === 'csv' ? 'text/csv;charset=utf-8'
      : tableFormat === 'tsv' ? 'text/tab-separated-values;charset=utf-8'
        : 'text/plain;charset=utf-8';
    const filename = tableFormat ? `粘贴表格.${extension}` : '粘贴内容.txt';
    this.pendingFiles.push(new File([pasted], filename, { type: mimeType }));
    this.renderAttachPreview();
    this.autoResize(input);
  }

  /** 手动输入的兜底：超过阈值后整段移入 TXT 附件，不截断、不丢字符。 */
  private handleInput(input: HTMLTextAreaElement): void {
    this.autoResize(input);
    this.syncAddMessageBtnIcon(Boolean(this.activeResponseController));
    if (Array.from(input.value).length <= LARGE_INPUT_TEXT_THRESHOLD) return;
    const content = input.value;
    input.value = '';
    this.pendingFiles.push(new File([content], '输入内容.txt', { type: 'text/plain;charset=utf-8' }));
    this.renderAttachPreview();
    this.autoResize(input);
    this.syncAddMessageBtnIcon(Boolean(this.activeResponseController));
  }

  private autoResize(input: HTMLTextAreaElement): void {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 120) + 'px';
  }

  private toggleMenu(force?: boolean): void {
    const menu = document.getElementById('commandMenu');
    const overlay = document.getElementById('menuOverlay');
    if (!menu || !overlay) return;
    const show = force ?? (menu.style.display !== 'block');
    menu.style.display = show ? 'block' : 'none';
    overlay.style.display = show ? 'block' : 'none';
  }

  /**
   * 加号按钮三态切换：响应中→停止■（优先级最高）；输入框有内容→发送➤；空→加号+。
   * 在 syncReadyState() 和 handleInput() 中调用。
   */
  private syncAddMessageBtnIcon(responding: boolean): void {
    const addMessageBtn = document.getElementById('addMessageBtn') as HTMLButtonElement | null;
    if (!addMessageBtn) return;
    const input = document.getElementById('userInput') as HTMLTextAreaElement | null;
    const hasText = Boolean(input && input.value.trim());
    if (responding) {
      addMessageBtn.textContent = '■';
      addMessageBtn.title = '停止响应';
      addMessageBtn.setAttribute('aria-label', '停止响应');
      addMessageBtn.setAttribute('aria-expanded', 'false');
      addMessageBtn.classList.toggle('add-message-btn--stop', true);
      addMessageBtn.classList.toggle('add-message-btn--send', false);
      this.closeAddMessageMenu();
    } else if (hasText) {
      addMessageBtn.textContent = '➤';
      addMessageBtn.title = '发送';
      addMessageBtn.setAttribute('aria-label', '发送');
      addMessageBtn.setAttribute('aria-expanded', 'false');
      addMessageBtn.classList.toggle('add-message-btn--stop', false);
      addMessageBtn.classList.toggle('add-message-btn--send', true);
      this.closeAddMessageMenu();
    } else {
      addMessageBtn.textContent = '+';
      addMessageBtn.title = '附加消息';
      addMessageBtn.setAttribute('aria-label', '附加消息');
      addMessageBtn.setAttribute('aria-expanded', 'false');
      addMessageBtn.classList.toggle('add-message-btn--stop', false);
      addMessageBtn.classList.toggle('add-message-btn--send', false);
    }
  }

  private syncReadyState(): void {
    const ready = this.useCase.isReady();
    const input = document.getElementById('userInput') as HTMLTextAreaElement | null;
    const banner = document.getElementById('notReady');
    const responding = Boolean(this.activeResponseController);
    if (input) {
      input.disabled = !ready || responding;
      // placeholder 跟着角色走（不能用写死的「继续对话…」把角色专属提示冲掉）
      input.placeholder = ready ? getRole(this.currentRole).placeholder : '请先到功能助手配置 LLM';
    }
    // 按钮三态切换（停止■ / 发送➤ / 加号+）由独立方法统一管理
    this.syncAddMessageBtnIcon(responding);
    // 📎 故意不管 ready：选文件是纯本地行为，不该被 LLM 配置挡住。
    // 未就绪时仍可选；发送链路不再做实时连通性探测，由远程工具装配自行降级。
    if (banner) banner.style.display = ready ? 'none' : 'block';
  }

  /** 是否 PDF：用于附件预览图标与页数转换分流。 */
  private isPdfFile(file: { name: string; type: string }): boolean {
    return /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
  }

  /** 附件预览：只显示文件名，绝不把 base64 / 文件内容拼进 DOM */
  private renderAttachPreview(): void {
    const root = document.getElementById('attachPreview');
    const mode = document.getElementById('attachMode');
    const btn = document.getElementById('attachBtn');
    if (!root) return;
    root.textContent = '';
    const has = this.pendingFiles.length > 0;
    const hasPdf = this.pendingFiles.some((f) => this.isPdfFile(f));
    root.style.display = has ? 'flex' : 'none';
    if (mode) mode.style.display = hasPdf ? 'flex' : 'none';
    btn?.classList.toggle('attach-btn--on', has);
    this.pendingFiles.forEach((file, index) => {
      const chip = document.createElement('span');
      chip.className = 'attach-chip';
      const name = document.createElement('span');
      name.className = 'attach-chip__name';
      const lowerName = file.name.toLowerCase();
      const icon = this.isPdfFile(file) || /\.(?:txt|csv|tsv)$/.test(lowerName)
        ? (/\.csv$/.test(lowerName) || /\.tsv$/.test(lowerName) ? '📊' : '📄')
        : '🖼️';
      name.textContent = `${icon} ${file.name}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'attach-chip__x';
      remove.title = '移除';
      remove.setAttribute('aria-label', `移除 ${file.name}`);
      remove.textContent = '×';
      remove.addEventListener('click', () => {
        this.pendingFiles.splice(index, 1);
        this.renderAttachPreview();
      });
      chip.append(name, remove);
      root.append(chip);
    });
  }

  private async handleSend(): Promise<void> {
    if (this.activeResponseController) {
      this.activeResponseController.abort();
      return;
    }
    const input = document.getElementById('userInput') as HTMLTextAreaElement | null;
    if (!input) return;
    if (input.disabled) {
      // 未配置 LLM 时输入被禁用，但附件按钮仍可用；别让用户点了发送没反应。
      const banner = document.getElementById('notReady');
      if (banner) banner.style.display = 'block';
      return;
    }
    const text = input.value.trim();
    const files = this.pendingFiles;
    const modeEl = document.getElementById('pdfMode') as HTMLSelectElement | null;
    const pdfMode = modeEl?.value === 'images' ? 'images' : 'text';
    // 纯附件无文字时补一句明确的问题，不让模型对着一张图猜用户要什么
    if (!text && files.length === 0) return;
    const selectPdfPages = async (pageCount: number, limit: number): Promise<string | null> => {
      const value = await this.dialog.show({
        type: 'prompt',
        title: '选择 PDF 转换页码',
        content: `PDF 共 ${pageCount} 页，默认自动转换上限为 ${limit} 页。请输入要转换的页码范围（例如：1-20,25,30-${pageCount}）；取消则跳过该 PDF。`,
        inputPlaceholder: `1-${limit}`,
        inputDefaultValue: `1-${limit}`,
        confirmText: '转换',
        cancelText: '跳过',
      });
      return typeof value === 'string' ? value : null;
    };
    input.value = '';
    this.autoResize(input);
    this.pendingFiles = [];
    this.renderAttachPreview();
    // 会话标题：首轮发送后旁路请模型概括成短标题。
    // 发起前记下 sessionId —— 模型返回前用户可能切走，写回时必须复核。
    const isFirstUserTurn = (this.history.getCurrentSession()?.messages ?? [])
      .filter((m) => m.role === 'user').length === 0;
    const titleSessionId = this.history.getCurrentSession()?.sessionId;
    const titleSourceText = text || '请阅读我附加的文件并说明其内容。';
    const historyStartIndex = this.history.getMessages().length;
    const responseController = new AbortController();
    this.activeResponseController = responseController;
    this.syncReadyState();
    try {
      await this.useCase.send(titleSourceText, {
        ...(files.length > 0 ? { files } : {}),
        pdfMode,
        selectPdfPages,
        signal: responseController.signal,
        onPdfProgress: (filename, completed, total) => {
          const progress = document.getElementById('attachProgress');
          if (progress) {
            progress.style.display = 'block';
            progress.textContent = `正在转换 ${filename}：${completed}/${total} 页`;
          }
        },
      });
    } finally {
      if (this.activeResponseController === responseController) {
        this.activeResponseController = null;
        this.syncReadyState();
      }
      const progress = document.getElementById('attachProgress');
      if (progress) { progress.style.display = 'none'; progress.textContent = ''; }
    }
    await this.renderLatestUserAttachments(historyStartIndex);
    if (!titleSessionId || this.history.getCurrentSession()?.sessionId === titleSessionId) {
      await this.renderTaskPlanActions();
    }
    if (isFirstUserTurn && titleSessionId && !responseController.signal.aborted) {
      // 先立刻刷新一次：send() 已写入短兜底标题，短输入（无需精炼）也要能看到。
      void this.updateTitle();
      // 刻意 fire-and-forget：标题只是展示增强，不该拖慢主流程，更不能让一个
      // 可能挂起的模型请求卡住 handleSend 收尾。精炼结果由 refineSessionTitle
      // 直接写进会话存储，页面离开只是少一次即时刷新，数据不会丢；失败静默降级。
      void this.useCase.refineSessionTitle(titleSourceText, titleSessionId)
        .then((refined) => { if (refined) void this.updateTitle(); })
        .catch(() => { /* 标题精炼失败不影响对话 */ });
    }
    // Agent 可能在本轮里启停/新建/删除插件。若面板正开着，立即重列，
    // 避免用户看到的是发送前的旧状态（「模型说已启用，面板仍禁用」的一半成因）。
    // 面板没打开时 refreshPluginPanel 会因找不到 root 直接返回，成本为零。
    if (this.plugin && document.getElementById('pluginPanelRoot')) {
      await this.refreshPluginPanel();
    }
  }

  /** 插件启用、凭据齐全且连接验证成功，才允许选择远程角色。 */
  private async refreshRemoteAvailability(updateRoleUi = true): Promise<void> {
    const previous = this.remoteAvailable;
    this.remoteAvailable = false;
    const config = loadRemoteMcpConfig();
    const provider = this.remoteToolKitProvider;
    const kv = this.kvKit?.service;
    if (config.enabled && config.endpoint && provider && kv) {
      try {
        const stored = await kv.readRaw('secrets', REMOTE_MCP_TOKEN_KEY);
        const token = typeof stored === 'string' ? stored.trim() : '';
        if (token) {
          const tools = await provider.testConnection(config.endpoint, token);
          this.remoteAvailable = tools.length > 0;
        }
      } catch (error) {
        console.warn('[remote-mcp] 连接验证失败：', error instanceof Error ? error.message : String(error));
      } finally {
        // 验证连接使用的是短连接；释放旧会话，实际调用时重新建立有效 MCP 会话。
        await provider.dispose().catch(() => { /* 连接验证结果优先 */ });
      }
    }
    if (updateRoleUi && previous !== this.remoteAvailable) this.syncRoleUI();
  }

  // ---------- 模型角色 ----------

  /**
   * 从会话数据里读角色。角色归属会话本身（ChatSessionData.role），
   * 不依赖页面侧 localStorage —— 换设备 / 清缓存 / 从历史列表打开都不会弄错。
   * 老会话没有 role 字段时回退默认（闲聊），向后兼容。
   */
  private async readSessionRole(sessionId: string): Promise<ChatRoleId> {
    const sessions = await this.history.getAllSessions();
    const data = sessions.find((s) => s.sessionId === sessionId)?.data;
    return parseRoleId(data?.role) ?? DEFAULT_ROLE_ID;
  }

  /** 把角色固化进当前会话数据（一旦写入，后续保存都会保留） */
  private async writeSessionRole(role: ChatRoleId): Promise<void> {
    await this.history.setCurrentSessionRole(role);
    localStorage.setItem(ROLE_STORAGE_KEY, role); // 只用于「全新用户默认角色」
  }

  /** 当前会话是否已有聊天记录（有则角色锁定，不允许切换） */
  private currentSessionHasMessages(): boolean {
    return (this.history.getCurrentSession()?.messages.length ?? 0) > 0;
  }

  /**
   * 切换角色 = 新建会话。但**已有聊天记录的会话不能切换** ——
   * 角色决定 system prompt 与背景知识，中途换角色会让同一段历史被
   * 两套不同的知识体系解释，上下文彻底乱套。用户须先新建会话。
   */
  private async switchRole(roleId: ChatRoleId): Promise<void> {
    const role = getRole(roleId);
    this.toggleRoleMenu(false);

    if (role.id === this.currentRole) return; // 点当前角色，什么都不做

    if (this.currentSessionHasMessages()) {
      await this.renderer.renderMessage(
        `当前会话已有聊天记录，角色已固定为「${getRole(this.currentRole).label}」，不能切换。`
        + '请点右上角「新建会话」后再选择角色。',
        false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false,
      );
      return;
    }

    // 空会话允许直接换角色：没有历史需要保持一致的解释口径。
    // 直接改写这个空会话的角色，不另建会话 —— 避免留下一堆空会话垃圾。
    this.currentRole = role.id;
    await this.writeSessionRole(role.id);
    await this.renderer.renderMessage(
      `已切换到「${role.label}」角色：${role.description}。`,
      false, null, null, undefined, undefined, false,
      undefined, undefined, undefined, undefined, undefined, false,
    );
    this.syncRoleUI();
    this.syncReadyState();
  }

  /** 角色是否被当前会话锁定（供 UI 显示「已固定」提示） */
  private isRoleLocked(): boolean {
    return this.currentSessionHasMessages();
  }

  /** 标题栏角色按钮 + 下拉：常驻可见，一眼知道当前是什么角色、是否已锁定 */
  private syncRoleUI(): void {
    const role = getRole(this.currentRole);
    const locked = this.isRoleLocked();
    const btn = document.getElementById('roleBtn');
    if (btn) {
      // 动态文本一律 textContent，绝不拼进 innerHTML
      btn.textContent = locked
        ? `${role.icon} ${role.label} 🔒`
        : `${role.icon} ${role.label} ▾`;
      btn.setAttribute('aria-label', locked
        ? `当前角色：${role.label}，本会话已固定`
        : `当前角色：${role.label}，点击切换`);
      btn.classList.toggle('role-btn--locked', locked);
    }
    const input = document.getElementById('userInput') as HTMLTextAreaElement | null;
    if (input && !input.disabled) input.placeholder = role.placeholder;

    const menu = document.getElementById('roleMenu');
    if (menu) {
      menu.textContent = '';
      if (locked) {
        const hint = document.createElement('div');
        hint.className = 'role-menu__hint';
        hint.textContent = '本会话已有聊天记录，角色已固定。新建会话后可重新选择。';
        menu.append(hint);
      }
      for (const item of CHAT_ROLES.filter((candidate) => candidate.id !== 'remote' || this.remoteAvailable || candidate.id === this.currentRole)) {
        const row = document.createElement('button');
        row.type = 'button';
        const isCurrent = item.id === this.currentRole;
        const disabled = locked && !isCurrent;
        row.className = 'role-option'
          + (isCurrent ? ' is-active' : '')
          + (disabled ? ' is-disabled' : '');
        row.disabled = disabled;
        const title = document.createElement('span');
        title.className = 'role-option__title';
        title.textContent = `${item.icon} ${item.label}`;
        const desc = document.createElement('span');
        desc.className = 'role-option__desc';
        desc.textContent = disabled ? '当前会话已锁定，新建会话后可切换' : item.id === 'remote' && !this.remoteAvailable ? '当前远程服务不可用，发送时由远程工具装配降级处理' : item.description;
        row.append(title, desc);
        if (!disabled) row.addEventListener('click', () => void this.switchRole(item.id));
        menu.append(row);
      }
    }
  }

  private toggleRoleMenu(force?: boolean): void {
    const menu = document.getElementById('roleMenu');
    if (!menu) return;
    const show = force ?? (menu.style.display !== 'block');
    menu.style.display = show ? 'block' : 'none';
    // 切换角色菜单时顺手关掉右上角菜单，避免两层浮层叠着
    if (show) this.toggleMenu(false);
  }

  // ---------- 会话管理 ----------

  private async restoreLastSession(): Promise<void> {
    const lastId = localStorage.getItem(LAST_SESSION_KEY);
    if (lastId) {
      const messages = await this.history.loadSession(lastId);
      if (messages) {
        // 角色从会话数据本身恢复，不靠页面侧映射
        this.kvKit?.service.setSessionScope(lastId);
        this.currentRole = await this.readSessionRole(lastId);
        await this.renderSession(messages);
        return;
      }
      localStorage.removeItem(LAST_SESSION_KEY);
    }
    // 没有上次会话：取最近一个，仍没有就新建一个空会话
    const sessions = await this.history.getAllSessions();
    if (sessions.length > 0) {
      const recent = sessions.sort((a, b) => b.data.updatedAt - a.data.updatedAt)[0]!;
      const messages = await this.history.loadSession(recent.sessionId);
      if (messages) {
        localStorage.setItem(LAST_SESSION_KEY, recent.sessionId);
        this.kvKit?.service.setSessionScope(recent.sessionId);
        this.currentRole = await this.readSessionRole(recent.sessionId);
        await this.renderSession(messages);
        return;
      }
    }
    // 全新会话沿用上次角色偏好。远程服务不可用不改变角色；发送时明确提示错误。
    const rememberedRole = parseRoleId(localStorage.getItem(ROLE_STORAGE_KEY)) ?? DEFAULT_ROLE_ID;
    this.currentRole = rememberedRole;
    await this.newSession(false);
  }

  /** 旧版计划操作区已移除；任务创建后立即执行。 */
  private async renderTaskPlanActions(): Promise<void> {
    document.getElementById('chatContainer')?.querySelectorAll('.task-plan-actions').forEach((node) => node.remove());
  }

  private async renderSession(messages: ChatMessage[]): Promise<void> {
    this.renderer.clearMessages();
    // 恢复附件本体只用于 UI 预览；会话持久化仍然只保存轻量引用。
    const resolved = await this.history.resolveAttachmentsForModel();
    const sorted = [...resolved].sort((a, b) => a.timestamp - b.timestamp);
    const container = document.getElementById('chatContainer');
    for (let index = 0; index < sorted.length; index++) {
      const msg = sorted[index]!;
      // 历史恢复不用打字机，避免刷新后逐字动画
      if (msg.displayMarkdown) {
        await this.renderer.renderMessage(
          msg.content, msg.role === 'user', null, null,
          msg.actionUrl, msg.actionText, false, undefined, msg.timestamp,
          undefined, msg.displayMarkdown, undefined, true, msg.messageId,
        );
      } else {
        await this.renderer.renderMessage(
          msg.content, msg.role === 'user', null, null,
          msg.actionUrl, msg.actionText, false, undefined, msg.timestamp,
          undefined, undefined, undefined, true, msg.messageId,
        );
      }
      if (msg.attachments?.length) {
        const bubble = container?.querySelectorAll<HTMLElement>('.message').item(index);
        if (bubble) this.renderMessageAttachments(bubble, msg.attachments);
      }
    }
    void this.updateTitle();
    await this.renderTaskPlanActions();
    this.scrollToBottom();
  }

  /** 本轮结束后回填用户消息附件；其中也包含工具实际送入模型的网页图片/PDF。 */
  private async renderLatestUserAttachments(startIndex: number): Promise<void> {
    const messages = this.history.getMessages();
    let index = -1;
    for (let i = messages.length - 1; i >= startIndex; i--) {
      if (messages[i]?.role === 'user' && messages[i]?.attachments?.length) { index = i; break; }
    }
    if (index < 0) return;
    // 解析完整消息快照后按历史中的 user 序号定位 DOM，避免中间的提示/工具消息
    // 以及异步渲染时序让附件挂到错误气泡；刷新历史时也走同一套映射。
    const resolved = (await this.history.resolveAttachmentsForModel())[index];
    if (!resolved?.attachments?.length) return;
    const userOrdinal = messages.slice(0, index + 1).filter((message) => message.role === 'user').length - 1;
    const userBubbles = document.getElementById('chatContainer')?.querySelectorAll<HTMLElement>('.message.user');
    const targetBubble = userBubbles?.item(userOrdinal) ?? userBubbles?.item(userBubbles.length - 1);
    if (targetBubble) this.renderMessageAttachments(targetBubble, resolved.attachments);
  }

  /** 图片/PDF/文本文件以预览或文件卡片展示，并提供独立下载入口。 */
  private renderMessageAttachments(bubble: HTMLElement, entries: ChatAttachmentEntry[]): void {
    bubble.querySelector('.msg-attachments')?.remove();
    const holder = document.createElement('div');
    holder.className = 'msg-attachments';
    // 附件消息与普通消息使用同一可用宽度，避免图片卡片被固定 220px 限窄。
    // 有附件时让消息 body 撑满消息内容区，附件网格随之等宽；最多两列。
    const messageBody = bubble.querySelector<HTMLElement>('.message-body');
    if (messageBody) messageBody.style.width = '100%';
    holder.style.width = '100%';
    holder.style.gridTemplateColumns = `repeat(${Math.min(entries.length, 2)}, minmax(0, 1fr))`;
    for (const entry of entries) {
      if (isChatAttachmentRef(entry)) {
        const fallback = document.createElement('span');
        fallback.className = 'msg-attachment';
        fallback.textContent = describeAttachment(entry);
        holder.append(fallback);
        continue;
      }
      const attachment = entry as ChatAttachment;
      const card = document.createElement('div');
      card.className = `msg-attachment-card msg-attachment-card--${attachment.kind}`;
      const previewUrl = attachment.kind === 'image'
        ? attachment.dataUri
        : attachment.kind === 'pdf-native'
          ? attachment.dataUri
          : attachment.kind === 'pdf-images'
            ? attachment.originalDataUri
          : attachment.kind === 'file'
            ? URL.createObjectURL(attachment.blob)
            : attachment.kind === 'text-file'
              ? URL.createObjectURL(new Blob([attachment.text], { type: attachment.mimeType }))
              : attachment.originalDataUri;
      const downloadBlob = attachment.kind === 'file'
        ? attachment.blob
        : attachment.kind === 'text-file'
          ? new Blob([attachment.text], { type: attachment.mimeType })
          : attachment.kind === 'pdf-text' && !attachment.originalDataUri
            ? new Blob([attachment.text], { type: 'text/plain;charset=utf-8' })
            : undefined;
      const downloadUrl = previewUrl ?? (downloadBlob ? URL.createObjectURL(downloadBlob) : '');
      const downloadName = attachment.kind === 'pdf-text' && !attachment.originalDataUri
        ? `${attachment.label.replace(/\.pdf$/i, '')}.txt`
        : attachment.label;

      if (attachment.kind === 'image' && previewUrl) {
        const preview = document.createElement('button');
        preview.type = 'button';
        preview.className = 'msg-attachment-preview';
        preview.title = `放大查看图片：${attachment.label}`;
        preview.setAttribute('aria-label', `放大查看图片：${attachment.label}`);
        const image = document.createElement('img');
        image.src = previewUrl;
        image.alt = attachment.label;
        image.loading = 'lazy';
        preview.append(image);
        preview.addEventListener('click', () => this.openImagePreview(previewUrl, attachment.label));
        card.append(preview);
      } else if (attachment.kind !== 'image') {
        const filename = document.createElement('div');
        filename.className = 'msg-attachment-file-name';
        filename.textContent = attachment.label;
        card.append(filename);
        if (attachment.kind === 'file' && attachment.characters !== undefined) {
          const metadata = document.createElement('div');
          metadata.className = 'msg-attachment-meta';
          metadata.textContent = `${attachment.characters.toLocaleString('zh-CN')} 字`;
          card.append(metadata);
        }
      }

      const actions = document.createElement('div');
      actions.className = 'msg-attachment-actions';
      if (attachment.kind === 'file'
        && (attachment.mimeType === 'text/markdown' || /\.md$/i.test(attachment.label))) {
        const preview = document.createElement('button');
        preview.type = 'button';
        preview.className = 'msg-attachment-download';
        preview.textContent = '预览';
        preview.setAttribute('aria-label', `预览 ${attachment.label}`);
        preview.addEventListener('click', () => this.renderer.previewFile?.(attachment.blob, attachment.label));
        actions.append(preview);
      }
      if (attachment.kind === 'image' || attachment.kind === 'pdf-images') {
        const name = document.createElement('span');
        name.className = 'msg-attachment-name';
        name.textContent = attachment.kind === 'pdf-images'
          ? `${describeAttachment(attachment)} · 已转换 ${attachment.pages.length} 页并提交模型`
          : `${describeAttachment(attachment)} · 已提交给模型`;
        actions.append(name);
      }
      if (attachment.sourceUrl) {
        const source = document.createElement('a');
        source.className = 'msg-attachment-download';
        source.href = attachment.sourceUrl;
        source.target = '_blank';
        source.rel = 'noopener noreferrer';
        source.textContent = '来源';
        source.title = attachment.sourceUrl;
        actions.append(source);
      }
      if (downloadUrl) {
        const download = document.createElement('a');
        download.className = 'msg-attachment-download';
        download.href = downloadUrl;
        download.download = downloadName;
        download.textContent = attachment.kind === 'pdf-text' && !attachment.originalDataUri ? '下载文字' : '下载';
        download.setAttribute('aria-label', `下载 ${downloadName}`);
        // App 内必须走与「导出会话」相同的 file:save → SAF 桥接。
        // GeckoView 的通用外部下载回调无法用 DownloadManager 保存 data: URI。
        download.addEventListener('click', (event) => {
          event.preventDefault();
          void this.downloadAttachment(downloadUrl, downloadBlob, downloadName);
        });
        actions.append(download);
      }
      card.append(actions);
      holder.append(card);
    }
    if (holder.childElementCount) {
      const body = bubble.querySelector('.message-body') ?? bubble;
      body.append(holder);
    }
  }

  /** 附件下载统一交给文件导出器：Web 使用浏览器下载，Android App 使用原生 SAF 保存。 */
  private async downloadAttachment(url: string, blob: Blob | undefined, filename: string): Promise<void> {
    try {
      // 已有 Blob（生成文件/文本附件）直接传递，避免经 object URL 再复制一次。
      // data: URL（图片/PDF）和历史 blob: URL 则由 Fetch API 解码为 Blob。
      const data = blob ?? await (async () => {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`读取附件失败（HTTP ${response.status}）`);
        return response.blob();
      })();
      const result = await this.exporter.exportBlob(data, filename);
      if (!result.success) {
        await this.renderer.renderMessage(`附件下载失败：${result.error ?? '未知错误'}`, false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '未知错误';
      await this.renderer.renderMessage(`附件下载失败：${message}`, false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false);
    }
  }

  /** 在当前聊天页面内预览图片，避免浏览器阻止顶层 data: URL 导航。 */
  private openImagePreview(src: string, label: string): void {
    document.querySelector('.chat-image-lightbox')?.remove();
    const overlay = document.createElement('div');
    overlay.className = 'chat-image-lightbox';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', `图片预览：${label}`);

    const toolbar = document.createElement('div');
    toolbar.className = 'chat-image-lightbox-toolbar';
    const filename = document.createElement('span');
    filename.className = 'chat-image-lightbox-filename';
    filename.textContent = label;
    const zoomOut = document.createElement('button');
    zoomOut.type = 'button';
    zoomOut.className = 'chat-image-lightbox-control';
    zoomOut.textContent = '−';
    zoomOut.setAttribute('aria-label', '缩小图片');
    const zoomLabel = document.createElement('span');
    zoomLabel.className = 'chat-image-lightbox-zoom';
    const zoomIn = document.createElement('button');
    zoomIn.type = 'button';
    zoomIn.className = 'chat-image-lightbox-control';
    zoomIn.textContent = '+';
    zoomIn.setAttribute('aria-label', '放大图片');
    const resetZoom = document.createElement('button');
    resetZoom.type = 'button';
    resetZoom.className = 'chat-image-lightbox-control';
    resetZoom.textContent = '适应窗口';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'chat-image-lightbox-close';
    close.textContent = '关闭';
    close.setAttribute('aria-label', '关闭图片预览');
    const controls = document.createElement('div');
    controls.className = 'chat-image-lightbox-controls';
    controls.append(zoomOut, zoomLabel, zoomIn, resetZoom, close);
    toolbar.append(filename, controls);

    const stage = document.createElement('div');
    stage.className = 'chat-image-lightbox-stage';
    const image = document.createElement('img');
    image.className = 'chat-image-lightbox-image';
    image.src = src;
    image.alt = label;
    image.draggable = false;
    stage.append(image);
    overlay.append(toolbar, stage);

    document.body.append(overlay);

    let zoom = 1;
    let panX = 0;
    let panY = 0;
    let dragging = false;
    let dragX = 0;
    let dragY = 0;
    const pointers = new Map<number, { x: number; y: number }>();
    let pinchStartDistance = 0;
    let pinchStartZoom = 1;
    let pinchStartMidpoint = { x: 0, y: 0 };
    let pinchStartPan = { x: 0, y: 0 };
    const fitImage = () => {
      if (!image.naturalWidth || !image.naturalHeight) return;
      const availableWidth = Math.max(1, stage.clientWidth);
      const availableHeight = Math.max(1, stage.clientHeight);
      const fit = Math.min(availableWidth / image.naturalWidth, availableHeight / image.naturalHeight, 1);
      image.style.width = `${image.naturalWidth * fit}px`;
      image.style.height = `${image.naturalHeight * fit}px`;
    };
    const renderZoom = () => {
      image.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
      image.style.cursor = zoom > 1 ? (dragging ? 'grabbing' : 'grab') : 'default';
      zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
      zoomOut.disabled = zoom <= 1;
      zoomIn.disabled = zoom >= 5;
    };
    const changeZoom = (next: number) => {
      zoom = Math.max(1, Math.min(5, next));
      if (zoom === 1) panX = panY = 0;
      renderZoom();
    };
    image.addEventListener('load', () => { fitImage(); renderZoom(); });
    if (image.complete) fitImage();
    zoomOut.addEventListener('click', () => changeZoom(zoom - 0.25));
    zoomIn.addEventListener('click', () => changeZoom(zoom + 0.25));
    resetZoom.addEventListener('click', () => changeZoom(1));
    stage.addEventListener('click', (event) => {
      if (event.target === stage) closePreview();
    });
    stage.addEventListener('wheel', (event) => {
      event.preventDefault();
      changeZoom(zoom + (event.deltaY < 0 ? 0.2 : -0.2));
    }, { passive: false });
    const pointerDistance = () => {
      const points = [...pointers.values()];
      return Math.hypot(points[0]!.x - points[1]!.x, points[0]!.y - points[1]!.y);
    };
    const pointerMidpoint = () => {
      const points = [...pointers.values()];
      return { x: (points[0]!.x + points[1]!.x) / 2, y: (points[0]!.y + points[1]!.y) / 2 };
    };
    stage.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      stage.setPointerCapture(event.pointerId);
      if (pointers.size === 2) {
        dragging = false;
        pinchStartDistance = Math.max(1, pointerDistance());
        pinchStartZoom = zoom;
        pinchStartMidpoint = pointerMidpoint();
        pinchStartPan = { x: panX, y: panY };
      } else if (pointers.size === 1 && zoom > 1) {
        dragging = true;
        dragX = event.clientX - panX;
        dragY = event.clientY - panY;
      }
      renderZoom();
    });
    stage.addEventListener('pointermove', (event) => {
      if (!pointers.has(event.pointerId)) return;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size >= 2) {
        const midpoint = pointerMidpoint();
        zoom = Math.max(1, Math.min(5, pinchStartZoom * pointerDistance() / pinchStartDistance));
        panX = pinchStartPan.x + midpoint.x - pinchStartMidpoint.x;
        panY = pinchStartPan.y + midpoint.y - pinchStartMidpoint.y;
        if (zoom === 1) panX = panY = 0;
      } else if (dragging) {
        panX = event.clientX - dragX;
        panY = event.clientY - dragY;
      }
      renderZoom();
    });
    const stopDragging = (event: PointerEvent) => {
      pointers.delete(event.pointerId);
      dragging = false;
      if (pointers.size === 1 && zoom > 1) {
        const remaining = [...pointers.values()][0]!;
        dragX = remaining.x - panX;
        dragY = remaining.y - panY;
        dragging = true;
      }
      renderZoom();
    };
    stage.addEventListener('pointerup', stopDragging);
    stage.addEventListener('pointercancel', stopDragging);
    renderZoom();

    const closePreview = () => {
      overlay.remove();
      document.removeEventListener('keydown', onKeyDown);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closePreview();
      else if (event.key === '+' || event.key === '=') changeZoom(zoom + 0.25);
      else if (event.key === '-') changeZoom(zoom - 0.25);
      else if (event.key === '0') changeZoom(1);
    };
    close.addEventListener('click', closePreview);
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) closePreview();
    });
    document.addEventListener('keydown', onKeyDown);
    close.focus();
  }

  /**
   * 从功能助手转交的未知棋谱 URL：固定使用 chat 角色并创建独立新会话。
   * 保留用户原先的默认角色偏好，只把本次会话锁定为 chat。
   */
  private async handleUrlTaskNavigation(rawUrl: string): Promise<void> {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      await this.renderer.renderMessage('收到的链接格式无效，无法交给 LLM 读取。', false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false);
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      await this.renderer.renderMessage('目前只支持读取 http / https 网页链接。', false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false);
      return;
    }

    const preferredRole = localStorage.getItem(ROLE_STORAGE_KEY);
    this.currentRole = 'chat';
    await this.newSession();
    // newSession 会把当前会话角色写为 chat；但这次是一次性委托，不覆盖用户
    // 下次手动新建会话时的默认角色偏好。
    if (preferredRole === null) localStorage.removeItem(ROLE_STORAGE_KEY);
    else localStorage.setItem(ROLE_STORAGE_KEY, preferredRole);

    const input = document.getElementById('userInput') as HTMLTextAreaElement | null;
    if (!input) return;
    // 只传递用户提交的 URL，不预设任务类型；由 LLM 自行判断页面内容与处理方式。
    input.value = rawUrl;
    this.autoResize(input);
    // 未配置 / 凭据不可用时 handleSend 会保留输入并显示现有 notReady 提示。
    await this.handleSend();
  }

  private async newSession(clearUI = true): Promise<void> {
    const id = await this.history.createSession('新对话');
    this.kvKit?.service.setSessionScope(id);
    localStorage.setItem(LAST_SESSION_KEY, id);
    // 角色固化进会话数据：新建的会话沿用当前角色
    // （切换角色时会先改 currentRole 再调这里）
    await this.writeSessionRole(this.currentRole);
    if (clearUI) {
      this.renderer.clearMessages();
      void this.updateTitle();
    }
    // 新会话不该把上一个会话里没发的附件带过去
    this.pendingFiles = [];
    this.renderAttachPreview();
    this.toggleMenu(false);
    this.syncRoleUI();
    this.syncReadyState();
  }

  /**
   * 标题栏显示会话数据里的 title（模型精炼后的短标题写在这里）。
   * 此前这里从消息里重算，导致 ChatUseCase 写进存储的 title 根本没被读到。
   * 统一再过一次 clampTitle，保证任何来源的标题都不超展示上限。
   */
  private async updateTitle(): Promise<void> {
    const el = document.getElementById('chatTitle');
    if (!el) return;
    const stored = await this.history.getCurrentSessionWithTitle();
    const title = stored ? clampTitle(stored.title) : '新对话';
    el.textContent = title;
    el.setAttribute('title', title); // 桌面端悬停可看全（精炼后本就很短）
  }

  /** 兜底标题：第一条 user 消息压平后截断到展示上限（不碰附件/base64） */
  private sessionTitle(meta: { sessionId: string; messages: ChatMessage[] }): string {
    const first = meta.messages.find((m) => m.role === 'user');
    return first ? clampTitle(first.content) : '新对话';
  }

  private scrollToBottom(): void {
    const container = document.getElementById('chatContainer');
    if (container) container.scrollTop = container.scrollHeight;
  }

  // ---------- 历史会话弹框：卡片式，显示时间 + 摘要 ----------

  private async showHistory(): Promise<void> {
    this.toggleMenu(false);
    const sessions = (await this.history.getAllSessions())
      .sort((a, b) => b.data.updatedAt - a.data.updatedAt);
    const currentId = this.history.getCurrentSession()?.sessionId;

    const cards = sessions.length === 0
      ? '<div class="session-empty">暂无历史会话</div>'
      : sessions.map((s) => {
        const active = s.sessionId === currentId ? ' session-card--active' : '';
        const time = this.formatTime(s.data.updatedAt);
        const summary = this.escapeHtml(this.sessionTitleFromSession(s));
        // 角色标识：从会话数据本身读取。老会话（角色字段落地前创建的）
        // 没有 role，按默认闲聊回退，并标「旧」提示这是回退值而非确证。
        const stored = parseRoleId(s.data.role);
        const role = getRole(stored ?? DEFAULT_ROLE_ID);
        const roleLabel = stored ? `${role.icon} ${role.label}` : `${role.icon} ${role.label}（旧）`;
        const roleBadge = `<span class="session-card__role">${this.escapeHtml(roleLabel)}</span>`;
        return `<div class="session-card${active}" data-session-id="${this.escapeHtml(s.sessionId)}">
          <div class="session-card__body">
            <div class="session-card__time">${time}${roleBadge}</div>
            <div class="session-card__summary">${summary}</div>
          </div>
          <button type="button" class="session-card__delete" title="删除会话" aria-label="删除会话">🗑</button>
        </div>`;
      }).join('');

    // show() 是阻塞式 Promise（点「关闭」才 resolve），不能 await 后再绑事件；
    // 先发起显示（DOM 同步插入），再绑定卡片点击。
    void this.dialog.show({
      // alert 类型不渲染任何按钮，用户只能点遮罩关闭；用 custom 给一个明确的关闭入口。
      type: 'custom',
      title: '历史会话',
      content: `<div class="session-history-panel"><div class="session-list">${cards}</div></div>`,
      buttons: [{ id: 'close', text: '关闭' }],
    });
    this.bindSessionCards();
  }

  private bindSessionCards(): void {
    document.querySelectorAll<HTMLElement>('.session-card').forEach((card) => {
      card.addEventListener('click', async (event) => {
        // 删除按钮在卡片内，冒泡上来的点击不能顺手把会话又打开一遍
        if ((event.target as HTMLElement).closest('.session-card__delete')) return;
        this.dialog.close();
        const id = card.getAttribute('data-session-id');
        if (!id) return;
        const messages = await this.history.loadSession(id);
        if (!messages) return;
        localStorage.setItem(LAST_SESSION_KEY, id);
        this.kvKit?.service.setSessionScope(id);
        // 关键：打开历史会话必须恢复它自己的角色，否则会用上一个会话的角色
        // 去解释这段历史（system prompt / 插件能力全错）。
        this.currentRole = await this.readSessionRole(id);
        await this.renderSession(messages);
        this.syncRoleUI();
        this.syncReadyState();
      });
      const deleteBtn = card.querySelector<HTMLButtonElement>('.session-card__delete');
      deleteBtn?.addEventListener('click', (event) => {
        event.stopPropagation();
        void this.confirmDeleteSession(card);
      });
    });
  }

  /**
   * 删除会话走卡片内联二次确认：WebDialog 是单例，不能嵌套弹确认框；
   * window.confirm 在 WebView 里行为不可控，与插件面板的删除保持一致。
   * 卡片上的会话标题只用于确认文案，textContent 写入防注入。
   */
  private async confirmDeleteSession(card: HTMLElement): Promise<void> {
    const id = card.getAttribute('data-session-id');
    if (!id || card.querySelector('.session-card__confirm')) return;

    const summary = card.querySelector('.session-card__summary')?.textContent ?? '';
    const bar = document.createElement('div');
    bar.className = 'session-card__confirm';
    // 整个确认栏的点击都不得冒泡到卡片（卡片 click = 打开该会话）
    bar.addEventListener('click', (e) => e.stopPropagation());
    const tip = document.createElement('span');
    tip.textContent = summary ? `确认删除「${summary}」？` : '确认删除该会话？';
    const yes = document.createElement('button');
    yes.type = 'button';
    yes.className = 'session-card__confirm-yes';
    yes.textContent = '确认删除';
    const no = document.createElement('button');
    no.type = 'button';
    no.textContent = '取消';
    no.addEventListener('click', () => bar.remove());
    yes.addEventListener('click', () => void (async () => {
      // deleteSession 会清空当前会话指针，是否删掉当前会话必须在调用前判定
      const wasCurrent = this.history.getCurrentSession()?.sessionId === id;
      try {
        await this.history.deleteSession(id);
        bar.remove();
        await this.afterSessionDeleted(id, wasCurrent);
      } catch (error) {
        tip.textContent = `删除失败：${error instanceof Error ? error.message : String(error)}`;
      }
    })());
    bar.append(tip, yes, no);
    card.append(bar);
  }

  /**
   * 删除后的页面收尾：列表即时刷新（不重开 dialog），若删的是当前会话，
   * 视图不能停在一个已删除的会话上 —— 切到剩余最近会话，没有就新建空会话。
   * 角色始终跟随实际打开的会话，避免用旧角色解释新会话。
   */
  private async afterSessionDeleted(sessionId: string, wasCurrent: boolean): Promise<void> {
    await this.memoryBindings?.clearSession(sessionId);
    await this.history.clearSessionTaskBindings(sessionId);
    const list = document.querySelector('.session-list');
    const card = Array.from(document.querySelectorAll<HTMLElement>('.session-card'))
      .find((c) => c.getAttribute('data-session-id') === sessionId);
    card?.remove();
    if (list && !list.querySelector('.session-card')) {
      const empty = document.createElement('div');
      empty.className = 'session-empty';
      empty.textContent = '暂无历史会话';
      list.append(empty);
    }

    if (!wasCurrent) return;
    if (sessionId === localStorage.getItem(LAST_SESSION_KEY)) {
      localStorage.removeItem(LAST_SESSION_KEY);
    }
    // 防御：存储层是异步的，个别实现可能仍列出刚删的 id，显式排除
    const remaining = (await this.history.getAllSessions())
      .filter((item) => item.sessionId !== sessionId)
      .sort((a, b) => b.data.updatedAt - a.data.updatedAt);
    const next = remaining[0];
    if (next) {
      const messages = await this.history.loadSession(next.sessionId);
      if (messages) {
        localStorage.setItem(LAST_SESSION_KEY, next.sessionId);
        this.kvKit?.service.setSessionScope(next.sessionId);
        this.currentRole = await this.readSessionRole(next.sessionId);
        await this.renderSession(messages);
      } else {
        await this.newSession();
      }
    } else {
      await this.newSession();
    }
    this.syncRoleUI();
    this.syncReadyState();
  }

  private sessionTitleFromSession(s: ChatSession): string {
    const stored = s.data.title?.trim();
    return stored
      ? clampTitle(stored)
      : this.sessionTitle({ sessionId: s.sessionId, messages: s.data.messages ?? [] });
  }

  // ---------- 导出 / 清空（仅当前会话） ----------

  private async exportCurrent(): Promise<void> {
    this.toggleMenu(false);
    const meta = this.history.getCurrentSession();
    if (!meta || meta.messages.length === 0) {
      await this.renderer.renderMessage('当前会话暂无消息可导出。', false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false);
      return;
    }
    const stored = await this.history.getCurrentSessionWithTitle();
    // 导出是独立快照：将附件引用还原为本体，确保 JSON 文件可离线携带。
    const exportMessages = await this.history.resolveAttachmentsForModel();
    const filename = `weiqi-chat-${new Date().toISOString().slice(0, 10)}.json`;
    const result = await this.exporter.exportJSON(
      {
        sessionId: meta.sessionId,
        title: clampTitle(stored?.title ?? this.sessionTitle(meta)),
        // 角色是会话固有属性，导出一并带上，避免回灌后角色丢失
        role: this.currentRole,
        messages: exportMessages,
      },
      filename,
    );
    const hasAttachments = meta.messages.some((m) => m.attachments?.length);
    const note = result.success && hasAttachments
      ? '（包含 PDF/图片附件本体，文件可能较大，请自行保管）'
      : '';
    await this.renderer.renderMessage(
      (result.success ? `已导出当前会话（${meta.messages.length} 条消息）` : `导出失败：${result.error ?? '未知错误'}`) + note,
      false, null, null, undefined, undefined, false,
      undefined, undefined, undefined, undefined, undefined, false,
    );
  }

  private async clearCurrent(): Promise<void> {
    this.toggleMenu(false);
    await this.history.clearCurrentSession();
    this.renderer.clearMessages();
    void this.updateTitle();
    this.pendingFiles = [];
    this.renderAttachPreview();
    // 清空后没有聊天记录了，角色解锁（按钮由 🔒 变回 ▾）
    this.syncRoleUI();
    this.syncReadyState();
    await this.renderer.renderMessage('当前会话已清空。', false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false);
  }

  // ---------- 用户提示词插件 ----------

  /** 已启用提示词插件按更新时间从早到晚执行，最后一个覆盖同 ID 的内容生效。 */
  private async reloadPromptPlugins(): Promise<void> {
    if (!this.promptManager) return;
    await this.promptManager.initialize(promptBootstrap.prompts.map((prompt) => ({
      ...prompt,
      source: `宿主内置 v${promptBootstrap.version}`,
      version: 1,
      updatedAt: 0,
    } as PromptEntry)));
    if (!this.plugin) {
      refreshConversationPrompts();
      refreshBrowserCapturePrompt();
      return;
    }
    try {
      const result = await applyEnabledPromptPlugins(this.promptManager, this.plugin.artifacts, this.plugin.runtime);
      for (const error of result.errors) console.warn('[prompts] 用户提示词插件：', error);
    } catch (error) {
      console.warn('[prompts] 读取用户提示词插件失败：', error);
    }
    refreshConversationPrompts();
    refreshBrowserCapturePrompt();
  }

  // ---------- 提示词列表（只读） ----------

  private async showPromptPanel(): Promise<void> {
    this.toggleMenu(false);
    void this.dialog.show({
      type: 'custom',
      title: '提示词目录（只读）',
      content: '<div style="text-align:left;max-width:100%;min-width:0;overflow-x:hidden"><div id="promptPanelBody" style="max-height:60vh;max-width:100%;min-width:0;overflow-y:auto;overflow-x:hidden;box-sizing:border-box"></div></div>',
      buttons: [{ id: 'close', text: '关闭' }],
    });
    const promptDialog = document.querySelector<HTMLElement>('.web-dialog');
    if (promptDialog) {
      promptDialog.style.width = '500px';
      promptDialog.style.maxWidth = 'calc(100vw - 40px)';
      promptDialog.style.boxSizing = 'border-box';
    }
    const body = document.getElementById('promptPanelBody');
    if (!body) return;
    body.replaceChildren();
    body.style.cssText = 'max-height:60vh;max-width:100%;min-width:0;overflow-y:auto;overflow-x:hidden;box-sizing:border-box';

    const entries = [...(this.promptManager?.list() ?? [])].sort((a, b) =>
      (a.module ?? '未分类').localeCompare(b.module ?? '未分类')
      || (a.level ?? 'unknown').localeCompare(b.level ?? 'unknown')
      || a.id.localeCompare(b.id));
    if (entries.length === 0) {
      const empty = document.createElement('p');
      empty.textContent = '暂无可用提示词。';
      body.appendChild(empty);
      return;
    }

    const levelOrder = ['core', 'entry', 'help', 'tool'];
    const levelLabels: Record<string, string> = {
      core: '全局基础', entry: '模块入口', help: '详细帮助', tool: '工具说明', unknown: '未标注等级',
    };
    const policyLabels: Record<string, string> = {
      always: '始终加载', on_demand: '按需加载', contextual: '条件加载',
    };
    const moduleLabels: Record<string, string> = {
      chat: '对话', task: '任务', memory: '记忆', skill: '技能', plugin: '插件',
      browser: '浏览器', remote: '远程访问', web: '网页', intent: '意图识别',
      files: '文件', system: '系统',
    };

    const makeDetails = (label: string, count: number, depth: number): HTMLDetailsElement => {
      const details = document.createElement('details');
      details.open = false;
      details.style.cssText = `border:1px solid #e5e7eb;border-radius:8px;margin:${depth === 0 ? '0 0 9px' : '6px 0'};overflow:hidden;min-width:0`;
      const summary = document.createElement('summary');
      summary.textContent = `${label}（${count}）`;
      summary.style.cssText = `padding:${depth === 0 ? '10px' : '8px 10px'};cursor:pointer;font-size:${depth === 0 ? '14px' : '13px'};font-weight:600;background:${depth === 0 ? '#f7f6fc' : '#fbfbfd'};overflow-wrap:anywhere`;
      details.appendChild(summary);
      const content = document.createElement('div');
      content.style.cssText = `padding:${depth === 0 ? '0 9px 8px' : '0 8px 7px'};min-width:0`;
      details.appendChild(content);
      return details;
    };

    const modules = new Map<string, typeof entries>();
    for (const entry of entries) {
      const key = entry.module || '未分类';
      const group = modules.get(key) ?? [];
      group.push(entry);
      modules.set(key, group);
    }

    for (const [module, moduleEntries] of modules) {
      const moduleLabel = moduleLabels[module] ? `${moduleLabels[module]} · ${module}` : module;
      const moduleDetails = makeDetails(moduleLabel, moduleEntries.length, 0);
      const moduleBody = moduleDetails.lastElementChild as HTMLElement;
      const levels = new Map<string, typeof entries>();
      for (const entry of moduleEntries) {
        const key = entry.level || 'unknown';
        const group = levels.get(key) ?? [];
        group.push(entry);
        levels.set(key, group);
      }
      const orderedLevels = [...levels.entries()].sort(([a], [b]) => {
        const ai = levelOrder.indexOf(a);
        const bi = levelOrder.indexOf(b);
        return (ai < 0 ? levelOrder.length : ai) - (bi < 0 ? levelOrder.length : bi) || a.localeCompare(b);
      });

      for (const [level, levelEntries] of orderedLevels) {
        const levelDetails = makeDetails(levelLabels[level] ?? level, levelEntries.length, 1);
        const levelBody = levelDetails.lastElementChild as HTMLElement;
        for (const entry of levelEntries) {
          const item = document.createElement('details');
          item.style.cssText = 'border-top:1px solid #eee;padding:7px 2px;min-width:0';
          const summary = document.createElement('summary');
          summary.style.cssText = 'cursor:pointer;min-width:0;overflow-wrap:anywhere';
          const name = document.createElement('strong');
          name.textContent = entry.name;
          name.style.cssText = 'font-size:13px;font-weight:600';
          const id = document.createElement('div');
          id.textContent = entry.id;
          id.style.cssText = 'font-size:11px;color:#888;line-height:1.45;overflow-wrap:anywhere;word-break:break-word;margin-top:2px';
          summary.append(name, id);

          const detail = document.createElement('div');
          detail.style.cssText = 'padding:7px 0 2px;min-width:0';
          const meta = document.createElement('div');
          meta.textContent = `加载：${policyLabels[entry.loadPolicy ?? ''] ?? '未标注'} · 来源：${entry.source}`;
          meta.style.cssText = 'font-size:11px;color:#888;line-height:1.45;overflow-wrap:anywhere;margin-bottom:6px';
          const content = document.createElement('pre');
          content.textContent = entry.content;
          content.style.cssText = 'margin:0;padding:9px;border-radius:6px;background:#f7f7fa;font-family:inherit;font-size:12px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;max-width:100%;box-sizing:border-box';
          const actions = document.createElement('div');
          actions.style.cssText = 'display:flex;justify-content:flex-end;margin-top:7px';
          const copyButton = document.createElement('button');
          copyButton.type = 'button';
          copyButton.textContent = '复制提示词';
          copyButton.style.cssText = 'font-size:12px;padding:4px 9px;border:1px solid #d1d5db;border-radius:6px;background:transparent;color:inherit;cursor:pointer';
          copyButton.addEventListener('click', (event) => {
            event.stopPropagation();
            void this.copyPluginText(entry.content, copyButton);
          });
          actions.appendChild(copyButton);
          detail.append(meta, content, actions);
          item.append(summary, detail);
          levelBody.appendChild(item);
        }
        moduleBody.appendChild(levelDetails);
      }
      body.appendChild(moduleDetails);
    }
  }

  // ---------- 插件管理面板（人工确认闸门） ----------

  /**
   * 列出全部工件，提供「查看完整源码 / 复制 / 启停 / 删除」。
   * 动态文本一律 textContent 构造 —— 插件名、id、源码都来自用户/LLM，绝不能拼进 innerHTML。
   */
  private async showPluginPanel(): Promise<void> {
    this.toggleMenu(false);
    // 每次重新打开面板都从干净状态开始，别把上次会话残留的定位目标带过来。
    this.pluginPanelFocus = undefined;
    // 每次打开都回到「全部」，不把上次筛选残留带进新会话（默认列表显示全部）
    this.pluginCategoryFilter = CATEGORY_ALL;
    // show() 是阻塞式 Promise（点关闭才 resolve），DOM 同步插入；
    // 先发起显示再填充内容，与 showHistory 同一套路。
    // 两个标签页共用同一个 dialog：本地工件 + 在线插件源。
    void this.dialog.show({
      type: 'custom',
      title: '插件管理',
      content:
        '<div class="plugin-panel" id="pluginPanelRoot">'
        + '<div class="plugin-panel__tabs" id="pluginPanelTabs">'
        + '<button type="button" class="plugin-panel__tab" data-tab="local">本地插件</button>'
        + '<button type="button" class="plugin-panel__tab" data-tab="online">在线插件</button>'
        + '<button type="button" class="plugin-panel__tab" data-tab="builtin">内置插件</button>'
        + '</div>'
        + '<div class="plugin-panel__categories" id="pluginPanelCategories"></div>'
        + '<div class="plugin-panel__body" id="pluginPanelBody"></div>'
        + '</div>',
      buttons: [{ id: 'close', text: '关闭' }],
    });
    // show() 内部同步把 DOM 挂到 document.body，此处可直接绑定标签切换。
    document.getElementById('pluginPanelTabs')
      ?.querySelectorAll<HTMLButtonElement>('.plugin-panel__tab')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const tab = btn.dataset['tab'];
          if (tab === 'local' || tab === 'online' || tab === 'builtin') {
            this.pluginPanelTab = tab;
            void this.refreshPluginPanel();
          }
        });
      });
    await this.refreshPluginPanel();
  }

  private async refreshPluginPanel(noStore = false): Promise<void> {
    const seq = ++this.pluginPanelSeq;
    const root = document.getElementById('pluginPanelRoot');
    const body = document.getElementById('pluginPanelBody');
    const bar = document.getElementById('pluginPanelCategories');
    if (!root || !body) return;
    if (bar) {
      bar.hidden = this.pluginPanelTab === 'builtin';
      this.buildCategoryBar(bar, [], this.pluginCategoryFilter, (next) => {
        this.pluginCategoryFilter = next;
        this.selectPluginCategory(next);
      });
    }

    // 标签高亮与当前选择一致（切页/重开都同步）
    root.querySelectorAll<HTMLButtonElement>('.plugin-panel__tab').forEach((btn) => {
      btn.classList.toggle('plugin-panel__tab--active', btn.dataset['tab'] === this.pluginPanelTab);
    });
    if (this.pluginPanelTab === 'online') {
      await this.refreshOnlinePanel(body, seq, noStore);
      return;
    }
    if (this.pluginPanelTab === 'builtin') {
      await this.refreshBuiltinPanel(body, seq);
      return;
    }

    body.replaceChildren();
    const plugin = this.plugin;
    if (!plugin) {
      body.appendChild(this.pluginPanelMessage('插件系统未就绪（当前只能自由聊天）。'));
      this.applyFlash(body);
      return;
    }

    let artifacts: PluginArtifact[];
    try {
      artifacts = await plugin.artifacts.list();
    } catch (error) {
      if (seq !== this.pluginPanelSeq || !root.isConnected) return;
      body.appendChild(this.pluginPanelMessage(
        `读取插件失败：${error instanceof Error ? error.message : String(error)}`,
      ));
      this.applyFlash(body);
      return;
    }
    // await 期间面板可能被关掉/重开：确认 root 仍挂载且是最新一次刷新
    if (seq !== this.pluginPanelSeq || !root.isConnected) return;
    if (document.getElementById('pluginPanelBody') !== body) return;

    if (artifacts.length === 0) {
      body.appendChild(this.pluginPanelMessage(
        '当前没有插件。切到「在线插件」标签可浏览并安装远程插件；或切到「插件开发」角色让智能体编写。',
      ));
      this.applyFlash(body);
      return;
    }
    const present: ExtensionCategory[] = [];
    for (const artifact of artifacts) {
      const card = this.buildPluginCard(artifact, plugin);
      const category = pluginCategory(artifact.pointId, artifact.category);
      card.dataset['category'] = category;
      card.dataset['panelKey'] = `local:${artifact.id}`;
      present.push(category);
      body.appendChild(card);
    }
    if (bar) {
      this.buildCategoryBar(bar, present, this.pluginCategoryFilter, (next) => {
        this.pluginCategoryFilter = next;
        this.selectPluginCategory(next);
      });
    }
    this.applyCategoryFilter(body, this.pluginCategoryFilter);
    this.applyFlash(body);
  }

  /** 内置插件由宿主提供，不从在线源安装；连接配置与凭据由宿主管理。 */
  private async refreshBuiltinPanel(body: HTMLElement, seq: number): Promise<void> {
    body.replaceChildren();
    const config = loadRemoteMcpConfig();
    const kv = this.kvKit?.service;
    const provider = this.remoteToolKitProvider;
    const card = document.createElement('section');
    card.className = 'plugin-card';
    card.style.cssText = 'padding:14px;border:1px solid #e5e3ef;border-radius:10px;background:#fff;';
    const heading = document.createElement('div');
    heading.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;';
    const title = document.createElement('strong');
    title.textContent = '🌐 远程';
    const state = document.createElement('span');
    state.style.cssText = 'font-size:12px;color:#777;';
    state.textContent = config.enabled ? '已启用' : '已禁用';
    heading.append(title, state);
    card.appendChild(heading);
    const description = document.createElement('p');
    description.textContent = '连接用户配置的 MCP 服务，将远程服务提供的工具接入对话。';
    description.style.cssText = 'margin:8px 0 12px;color:#777;font-size:12px;line-height:1.6;';
    card.appendChild(description);

    const field = (labelText: string, type: string, value: string, placeholder: string): HTMLInputElement => {
      const label = document.createElement('label');
      label.textContent = labelText;
      label.style.cssText = 'display:block;margin:10px 0 5px;font-size:12px;color:#555;';
      card.appendChild(label);
      const input = document.createElement('input');
      input.type = type;
      input.value = value;
      input.placeholder = placeholder;
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.style.cssText = 'width:100%;box-sizing:border-box;padding:9px 10px;border:1px solid #d9d6f5;border-radius:8px;font:13px monospace;color:#333;background:#fff;';
      card.appendChild(input);
      return input;
    };
    const endpoint = field('MCP 服务地址', 'url', config.endpoint, 'https://example.com/mcp');
    const token = field('Access Token', 'password', '', '留空则沿用已保存的 Token');
    const tokenStatus = document.createElement('p');
    tokenStatus.style.cssText = 'margin:6px 0;color:#888;font-size:11px;';
    tokenStatus.textContent = '正在读取凭据状态…';
    card.appendChild(tokenStatus);
    if (kv) {
      void kv.readRaw('secrets', REMOTE_MCP_TOKEN_KEY).then((value) => {
        if (!tokenStatus.isConnected || seq !== this.pluginPanelSeq) return;
        tokenStatus.textContent = typeof value === 'string' && value.trim() ? 'Access Token 已保存（不会回显）。' : '尚未配置 Access Token。';
      }).catch(() => { tokenStatus.textContent = '读取凭据状态失败。'; });
    }
    const security = document.createElement('p');
    security.textContent = '服务地址保存在本地配置；Access Token 保存在 secrets 域，不回显，也不会进入模型上下文或聊天记录。';
    security.style.cssText = 'margin:8px 0;color:#8a6d00;font-size:11px;line-height:1.5;';
    card.appendChild(security);
    const feedback = document.createElement('p');
    feedback.style.cssText = 'min-height:18px;margin:8px 0 0;font-size:12px;line-height:1.5;color:#555;overflow-wrap:anywhere;';
    card.appendChild(feedback);

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:12px;';
    card.appendChild(actions);
    const makeButton = (label: string, primary = false): HTMLButtonElement => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.style.cssText = primary
        ? 'padding:8px 12px;border:0;border-radius:7px;background:#5b4b9e;color:#fff;font-size:12px;cursor:pointer;'
        : 'padding:8px 12px;border:1px solid #ddd;border-radius:7px;background:#fff;color:#555;font-size:12px;cursor:pointer;';
      actions.appendChild(button);
      return button;
    };
    const saveButton = makeButton('测试连接并保存', true);
    const toggleButton = makeButton(config.enabled ? '禁用' : '启用');
    const clearButton = makeButton('清除凭据');
    clearButton.hidden = true;
    if (kv) void kv.readRaw('secrets', REMOTE_MCP_TOKEN_KEY).then((value) => {
      clearButton.hidden = !(typeof value === 'string' && value.trim());
    });

    const saveConnection = async (enable: boolean): Promise<void> => {
      if (!kv || !provider) throw new Error('宿主存储或 MCP 客户端尚未就绪');
      const url = endpoint.value.trim();
      const entered = token.value.trim();
      const saved = await kv.readRaw('secrets', REMOTE_MCP_TOKEN_KEY);
      const accessToken = entered || (typeof saved === 'string' ? saved.trim() : '');
      if (!url) throw new Error('请填写 MCP 服务地址');
      if (!accessToken) throw new Error('请填写 Access Token');
      feedback.textContent = '正在测试 MCP 连接…';
      const tools = await provider.testConnection(url, accessToken);
      if (tools.length === 0) throw new Error('连接成功，但服务端没有提供工具');
      if (entered) {
        const stored = await kv.put('secrets', REMOTE_MCP_TOKEN_KEY, entered);
        if (!stored.ok) throw new Error(stored.reason ?? 'Token 保存失败');
      }
      saveRemoteMcpConfig({ endpoint: url, enabled: enable });
      token.value = '';
      feedback.textContent = `连接成功，发现 ${tools.length} 个工具：${tools.slice(0, 8).join('、')}${tools.length > 8 ? '…' : ''}`;
      await this.refreshRemoteAvailability(true);
      if (this.remoteAvailable) state.textContent = '已启用 · 已连接';
      else state.textContent = enable ? '连接未就绪' : '已禁用';
      toggleButton.textContent = enable ? '禁用' : '启用';
    };
    saveButton.addEventListener('click', () => {
      saveButton.disabled = true;
      void saveConnection(config.enabled).catch((error: unknown) => {
        feedback.textContent = error instanceof Error ? error.message : String(error);
      }).finally(() => { saveButton.disabled = false; });
    });
    toggleButton.addEventListener('click', () => {
      toggleButton.disabled = true;
      if (config.enabled) {
        try {
          saveRemoteMcpConfig({ endpoint: endpoint.value.trim() || config.endpoint, enabled: false });
          void provider?.dispose();
          void this.refreshRemoteAvailability(true).then(() => {
            state.textContent = '已禁用';
            toggleButton.textContent = '启用';
            feedback.textContent = '远程插件已禁用，LLM 不再接收远程工具。';
          });
        } catch (error) { feedback.textContent = error instanceof Error ? error.message : String(error); }
        finally { toggleButton.disabled = false; }
      } else {
        void saveConnection(true).catch((error: unknown) => {
          feedback.textContent = error instanceof Error ? error.message : String(error);
        }).finally(() => { toggleButton.disabled = false; });
      }
    });
    clearButton.addEventListener('click', () => {
      if (!kv) return;
      clearButton.disabled = true;
      void kv.remove('secrets', REMOTE_MCP_TOKEN_KEY).then(() => {
        saveRemoteMcpConfig({ endpoint: endpoint.value.trim(), enabled: false });
        void provider?.dispose();
        token.value = '';
        tokenStatus.textContent = '尚未配置 Access Token。';
        clearButton.hidden = true;
        state.textContent = '已禁用';
        toggleButton.textContent = '启用';
        feedback.textContent = '已清除凭据并禁用远程插件。';
        return this.refreshRemoteAvailability(true);
      }).catch((error: unknown) => {
        feedback.textContent = error instanceof Error ? error.message : String(error);
      }).finally(() => { clearButton.disabled = false; });
    });
    body.appendChild(card);
    body.appendChild(this.buildGitHubBuiltinCard());
    body.appendChild(this.buildMemoryBuiltinCard());
  }

  /** 内置 GitHub 插件卡片：凭证使用 secrets 域保存，请求由当前客户端直连 api.github.com。 */
  private buildGitHubBuiltinCard(): HTMLElement {
    const config = loadGitHubPluginConfig();
    const kv = this.kvKit?.service;
    const provider = this.githubToolKitProvider;
    const card = document.createElement('section');
    card.className = 'plugin-card';
    card.style.cssText = 'padding:14px;border:1px solid #e5e3ef;border-radius:10px;background:#fff;';
    const heading = document.createElement('div');
    heading.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;';
    const title = document.createElement('strong');
    title.textContent = '🐙 GitHub';
    const state = document.createElement('span');
    state.style.cssText = 'font-size:12px;color:#777;';
    state.textContent = config.enabled ? '已启用' : '默认禁用';
    heading.append(title, state);
    card.appendChild(heading);

    const description = document.createElement('p');
    description.textContent = '通用 GitHub REST 在线访问能力。启用后所有角色均可通过 help(github) 使用仓库读取、列表、比较、写入和批量提交。请求由本地客户端直接访问 GitHub，不经过远程代理。';
    description.style.cssText = 'margin:8px 0 12px;color:#777;font-size:12px;line-height:1.6;';
    card.appendChild(description);

    const label = document.createElement('label');
    label.textContent = 'GitHub Fine-grained Personal Access Token';
    label.style.cssText = 'display:block;margin:10px 0 5px;font-size:12px;color:#555;';
    card.appendChild(label);
    const token = document.createElement('input');
    token.type = 'password';
    token.autocomplete = 'off';
    token.spellcheck = false;
    token.placeholder = '粘贴 GitHub Token；留空沿用已保存凭据';
    token.style.cssText = 'width:100%;box-sizing:border-box;padding:9px 10px;border:1px solid #d9d6f5;border-radius:8px;font:13px monospace;color:#333;background:#fff;';
    card.appendChild(token);

    const tokenStatus = document.createElement('p');
    tokenStatus.style.cssText = 'margin:6px 0;color:#888;font-size:11px;';
    tokenStatus.textContent = '正在读取凭据状态…';
    card.appendChild(tokenStatus);
    if (kv) {
      void kv.readRaw('secrets', GITHUB_TOKEN_KEY).then((value) => {
        if (!tokenStatus.isConnected) return;
        tokenStatus.textContent = typeof value === 'string' && value.trim()
          ? 'GitHub Token 已保存（不会回显）。'
          : '尚未配置 GitHub Token。';
      }).catch(() => { tokenStatus.textContent = '读取凭据状态失败。'; });
    }

    const security = document.createElement('p');
    security.textContent = 'Token 保存在本地 secrets 域，不进入提示词、工具参数或聊天记录。建议只授予需要的仓库权限；本地凭据存储不等同于硬件级密钥库。';
    security.style.cssText = 'margin:8px 0;color:#8a6d00;font-size:11px;line-height:1.5;';
    card.appendChild(security);
    const feedback = document.createElement('p');
    feedback.style.cssText = 'min-height:18px;margin:8px 0 0;font-size:12px;line-height:1.5;color:#555;overflow-wrap:anywhere;';
    card.appendChild(feedback);

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:12px;';
    card.appendChild(actions);
    const makeButton = (text: string, primary = false): HTMLButtonElement => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = text;
      button.style.cssText = primary
        ? 'padding:8px 12px;border:0;border-radius:7px;background:#5b4b9e;color:#fff;font-size:12px;cursor:pointer;'
        : 'padding:8px 12px;border:1px solid #ddd;border-radius:7px;background:#fff;color:#555;font-size:12px;cursor:pointer;';
      actions.appendChild(button);
      return button;
    };
    const enableButton = makeButton(config.enabled ? '重新测试并启用' : '测试连接并启用', true);
    const toggleButton = makeButton(config.enabled ? '禁用' : '启用');
    const clearButton = makeButton('清除凭据');
    clearButton.hidden = true;
    if (kv) void kv.readRaw('secrets', GITHUB_TOKEN_KEY).then((value) => {
      clearButton.hidden = !(typeof value === 'string' && value.trim());
    });

    const enable = async (): Promise<void> => {
      if (!kv || !provider) throw new Error('本地凭据存储或 GitHub 插件尚未就绪');
      const entered = token.value.trim();
      const saved = await kv.readRaw('secrets', GITHUB_TOKEN_KEY);
      const accessToken = entered || (typeof saved === 'string' ? saved.trim() : '');
      if (!accessToken) throw new Error('请填写 GitHub Token');
      feedback.textContent = '正在直连 GitHub 验证凭据…';
      const login = await provider.testConnection(accessToken);
      if (entered) {
        const stored = await kv.put('secrets', GITHUB_TOKEN_KEY, entered);
        if (!stored.ok) throw new Error(stored.reason ?? 'GitHub Token 保存失败');
      }
      saveGitHubPluginConfig({ enabled: true });
      token.value = '';
      state.textContent = '已启用 · @' + login;
      toggleButton.textContent = '禁用';
      feedback.textContent = 'GitHub 连接成功。所有角色现在都可以调用 help(github)。';
      clearButton.hidden = false;
    };

    enableButton.addEventListener('click', () => {
      enableButton.disabled = true;
      void enable().catch((error: unknown) => {
        feedback.textContent = error instanceof Error ? error.message : String(error);
      }).finally(() => { enableButton.disabled = false; });
    });
    toggleButton.addEventListener('click', () => {
      toggleButton.disabled = true;
      try {
        if (loadGitHubPluginConfig().enabled) {
          saveGitHubPluginConfig({ enabled: false });
          state.textContent = '已禁用';
          toggleButton.textContent = '启用';
          feedback.textContent = 'GitHub 插件已禁用，所有角色不再加载 GitHub 工具。凭据保留。';
        } else {
          void enable().catch((error: unknown) => {
            feedback.textContent = error instanceof Error ? error.message : String(error);
          }).finally(() => { toggleButton.disabled = false; });
          return;
        }
      } catch (error) {
        feedback.textContent = error instanceof Error ? error.message : String(error);
      } finally {
        toggleButton.disabled = false;
      }
    });
    clearButton.addEventListener('click', () => {
      if (!kv) return;
      clearButton.disabled = true;
      void kv.remove('secrets', GITHUB_TOKEN_KEY).then(() => {
        saveGitHubPluginConfig({ enabled: false });
        token.value = '';
        tokenStatus.textContent = '尚未配置 GitHub Token。';
        clearButton.hidden = true;
        state.textContent = '已禁用';
        toggleButton.textContent = '启用';
        feedback.textContent = '已清除 GitHub Token 并禁用插件。';
      }).catch((error: unknown) => {
        feedback.textContent = error instanceof Error ? error.message : String(error);
      }).finally(() => { clearButton.disabled = false; });
    });
    return card;
  }

  /** 内置记忆插件卡片：负责导入/导出；条目浏览与会话绑定由 Chat 页记忆弹层管理。 */
  private async loadBoundMemoryContext(sessionId: string): Promise<string> {
    if (!this.memoryPlugin || !this.memoryBindings) return '';
    const ids = await this.memoryBindings.list(sessionId);
    const entries = await this.memoryPlugin.readEntries(ids);
    return entries.map((entry) => entry.content).join('\n\n');
  }

  /** 「最近使用」按绑定关系的 updatedAt 从新到旧列出可恢复的记忆；只展示，不自动绑定。 */
  private async recentMemoryEntries(sessionId: string): Promise<Array<{ id: string; title: string; summary: string; characterCount: number; sourceTitle: string; updatedAt: number }>> {
    if (!this.memoryPlugin || !this.memoryBindings) return [];
    const [bindings, sessions, entries] = await Promise.all([
      this.memoryBindings.listRecentBindings(), this.history.getAllSessions(), this.memoryPlugin.listEntries(),
    ]);
    const sessionById = new Map(sessions.map((session) => [session.sessionId, session]));
    const entryById = new Map(entries.map((entry) => [entry.id, entry]));
    const seen = new Set<string>();
    const recent: Array<{ id: string; title: string; summary: string; characterCount: number; sourceTitle: string; updatedAt: number }> = [];
    for (const binding of bindings) {
      if (binding.sessionId === sessionId || !sessionById.has(binding.sessionId)) continue;
      const sourceTitle = sessionById.get(binding.sessionId)?.data.title || '未命名会话';
      for (const id of binding.memoryIds) {
        const entry = entryById.get(id);
        if (!entry || seen.has(id)) continue;
        seen.add(id);
        recent.push({ id: entry.id, title: entry.title, summary: entry.summary, characterCount: entry.characterCount, sourceTitle, updatedAt: binding.updatedAt });
      }
    }
    return recent;
  }

  /** 当前会话有绑定时默认看「已绑定」，绑定为空时默认看「最近使用」。 */
  private defaultMemoryTab(boundCount: number): 'bound' | 'recent' {
    return boundCount > 0 ? 'bound' : 'recent';
  }

  /** 根据当前会话内容对记忆条目做轻量相关性排序；推荐不等于绑定。 */
  private async recommendMemoryEntries(sessionId: string): Promise<Array<{ id: string; title: string; summary: string; characterCount: number }>> {
    if (!this.memoryPlugin) return [];
    const session = this.history.getCurrentSession();
    const messages = session?.sessionId === sessionId ? session.messages : [];
    const query = messages.slice(-8).map((message) => message.content).join(' ').slice(-4000).toLocaleLowerCase();
    const entries = await this.memoryPlugin.listEntries();
    const segments = query.match(/[\p{Script=Han}]+|[a-z0-9_-]{3,}/giu) ?? [];
    const terms = segments.flatMap((segment) => {
      if (!/^[\p{Script=Han}]+$/u.test(segment)) return [segment];
      if (segment.length === 1) return [segment];
      return Array.from({ length: segment.length - 1 }, (_, index) => segment.slice(index, index + 2));
    });
    // 先用本地标题/摘要做候选召回，再让 LLM 从有限候选中排序；不发送记忆正文。
    const scored = entries.map((entry) => {
      const title = entry.title.toLocaleLowerCase();
      const summary = entry.summary.toLocaleLowerCase();
      const score = terms.reduce((total, term) => {
        const normalized = term.toLocaleLowerCase();
        return total + (title.includes(normalized) ? Math.min(term.length, 6) * 3
          : summary.includes(normalized) ? Math.min(term.length, 6) : 0);
      }, 0);
      return { entry, score };
    }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score).slice(0, 20);

    const recommendations = new Map(scored.map(({ entry }) => [entry.id, entry]));
    // 最近使用过的记忆也作为候选，适合用户开新会话继续此前话题；只推荐，不自动绑定。
    if (query) {
      const recent = await this.recentMemoryEntries(sessionId);
      for (const { id, title, summary, characterCount } of recent) recommendations.set(id, { id, title, summary, characterCount, content: summary });
    }
    const candidates = [...recommendations.values()].slice(0, 30);
    const candidateIds = await this.useCase.recommendMemoryIds(query, candidates.map(({ id, title, summary }) => ({ id, title, summary })));
    const selectedIds = candidateIds ?? candidates.slice(0, 12).map((entry) => entry.id);
    const byId = new Map(candidates.map((entry) => [entry.id, entry]));
    return selectedIds.map((id) => byId.get(id)).filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
      .map((entry) => ({ id: entry.id, title: entry.title, summary: entry.summary, characterCount: entry.characterCount }));
  }

  /** 任务是用户资源：历史记录长期保留，绑定只影响当前会话，不删除任务正文。 */
  private async showTaskPanel(): Promise<void> {
    const panelSeq = ++this.taskPanelSeq;
    const sessionId = this.history.getCurrentSession()?.sessionId;
    if (!sessionId) {
      await this.dialog.show({ type: 'alert', title: '任务不可用', content: '请先创建或打开一个会话。' });
      return;
    }
    let plans: Awaited<ReturnType<ChatHistoryManager['getAllTaskPlans']>>;
    let boundIds: string[];
    try {
      [plans, boundIds] = await Promise.all([
        this.history.getAllTaskPlans(), this.history.getSessionTaskIds(sessionId),
      ]);
    } catch (error) {
      await this.dialog.show({ type: 'alert', title: '任务读取失败', content: error instanceof Error ? error.message : '暂时无法读取任务。' });
      return;
    }
    const byId = new Map(plans.map((plan) => [plan.id, plan]));
    const bound = boundIds.map((id) => byId.get(id)).filter((plan): plan is NonNullable<typeof plan> => Boolean(plan));
    const statusText: Record<string, string> = { pending: '未完成', running: '执行中', completed: '已完成', failed: '失败' };
    const renderEntry = (plan: typeof plans[number], kind: 'bound' | 'history'): string => {
      const checked = boundIds.includes(plan.id) ? ' checked' : '';
      const control = kind === 'history'
        ? `<input type="checkbox" class="task-select" data-task-status="${plan.status}" value="${this.escapeHtml(plan.id)}"${checked} aria-label="绑定任务 ${this.escapeHtml(plan.title)}">`
        : '';
      const activate = ['pending', 'failed', 'running'].includes(plan.status)
        ? `<button type="button" class="task-activate" data-task-id="${this.escapeHtml(plan.id)}">设为当前</button>` : '';
      const actions = kind === 'bound'
        ? `${activate}<button type="button" class="task-unbind" data-task-id="${this.escapeHtml(plan.id)}">解绑</button>`
        : '';
      const summary = plan.objective || plan.analysis || '暂无摘要';
      return `<article class="task-entry" data-task-id="${this.escapeHtml(plan.id)}">${control}
        <div class="task-entry__body">
          <strong title="${this.escapeHtml(plan.title)}">${this.escapeHtml(plan.title)}</strong>
          <span class="task-entry__meta"><span class="task-status task-status--${plan.status}">${statusText[plan.status] ?? plan.status}</span><span>${new Date(plan.createdAt).toLocaleString('zh-CN')}</span></span>
          <p class="task-entry__summary">${this.escapeHtml(summary)}</p>
          <details><summary>执行详情</summary>
            <div class="task-entry__detail">${this.escapeHtml(plan.objective)}

${plan.steps.map((step, index) => `${index + 1}. [${step.status}] ${step.description}${step.result ? `\n   ${step.result}` : ''}`).join(String.fromCharCode(10))}

验证：${this.escapeHtml(plan.verification.join('；') || '未设置')}</div>
            <div class="task-trace" data-task-trace="${this.escapeHtml(plan.id)}">加载执行记录…</div>
          </details>
        </div><div class="task-entry__actions">${actions}<button type="button" class="task-delete" data-task-id="${this.escapeHtml(plan.id)}">删除</button></div>
      </article>`;
    };
    const content = `<div class="task-panel">
      <div class="memory-tabs" role="tablist" aria-label="任务资源">
        <button type="button" class="memory-tab is-active" data-task-tab="bound" role="tab" aria-selected="true">已绑定（${bound.length}）</button>
        <button type="button" class="memory-tab" data-task-tab="history" role="tab" aria-selected="false">历史（${plans.length}）</button>
      </div>
      <section class="memory-tab-panel is-active" data-task-panel="bound" role="tabpanel">
        ${bound.length ? bound.map((plan) => renderEntry(plan, 'bound')).join('') : '<p class="memory-empty">当前会话还没有绑定任务</p>'}
      </section>
      <section class="memory-tab-panel" data-task-panel="history" role="tabpanel">
        <p class="memory-help">选择要关联到当前会话的任务。未完成任务最多关联一个，已完成任务可关联多个。</p>
        ${plans.length ? plans.map((plan) => renderEntry(plan, 'history')).join('') : '<p class="memory-empty">还没有创建过任务</p>'}
      </section>
      <div class="task-cleanup"><label for="task-cleanup-days">删除创建时间早于</label><input id="task-cleanup-days" type="number" min="0" step="1" value="90"><span>天的任务</span><button type="button" id="task-cleanup-button">删除</button></div>
    </div>`;
    void this.dialog.show({ type: 'custom', title: '会话任务', content, buttons: [{ id: 'close', text: '关闭' }, { id: 'bind', text: '保存绑定' }] });
    const taskDialog = document.querySelector<HTMLElement>('.web-dialog');
    if (taskDialog) {
      taskDialog.style.width = '480px';
      taskDialog.style.maxWidth = 'calc(100vw - 32px)';
      taskDialog.style.minWidth = '0';
      taskDialog.style.boxSizing = 'border-box';
    }
    document.querySelectorAll<HTMLInputElement>('.task-select').forEach((input) => input.addEventListener('change', () => {
      if (!input.checked || input.dataset['taskStatus'] === 'completed') return;
      document.querySelectorAll<HTMLInputElement>('.task-select').forEach((other) => {
        if (other !== input && other.dataset['taskStatus'] !== 'completed') other.checked = false;
      });
    }));
    document.querySelectorAll<HTMLButtonElement>('.memory-tab[data-task-tab]').forEach((tab) => tab.addEventListener('click', () => {
      const selected = tab.dataset['taskTab'];
      document.querySelectorAll<HTMLButtonElement>('.memory-tab[data-task-tab]').forEach((item) => {
        const active = item === tab; item.classList.toggle('is-active', active); item.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll<HTMLElement>('[data-task-panel]').forEach((panel) => panel.classList.toggle('is-active', panel.dataset['taskPanel'] === selected));
    }));
    document.querySelectorAll<HTMLButtonElement>('.task-activate').forEach((button) => button.addEventListener('click', () => {
      const id = button.dataset['taskId']; if (!id) return;
      void this.history.activateTask(id, sessionId).then(() => { this.dialog.close(); return this.showTaskPanel(); });
    }));
    document.querySelectorAll<HTMLButtonElement>('.task-unbind').forEach((button) => button.addEventListener('click', () => {
      const id = button.dataset['taskId']; if (!id) return;
      this.dialog.close(); void this.history.unbindTaskFromSession(sessionId, id).then(() => this.showTaskPanel());
    }));
    document.querySelectorAll<HTMLButtonElement>('.task-delete').forEach((button) => button.addEventListener('click', async () => {
      const id = button.dataset['taskId']; if (!id) return;
      const plan = byId.get(id);
      if (!plan || !await this.dialog.show({
        type: 'confirm', title: '删除任务',
        content: `确定删除任务“${this.escapeHtml(plan.title)}”？聊天记录不会删除。`,
        confirmText: '删除', cancelText: '取消',
      })) return;
      void (async () => {
        const current = await this.history.getCurrentTaskPlan();
        if (current?.id === id) this.activeResponseController?.abort();
        await this.history.deleteTask(id);
        this.dialog.close(); await this.showTaskPanel();
      })();
    }));
    const bindButton = document.querySelector<HTMLButtonElement>('.web-dialog__btn[data-btn-id="bind"]');
    bindButton?.addEventListener('click', () => {
      const panel = document.querySelector<HTMLElement>('.task-panel');
      const ids = panel ? Array.from(panel.querySelectorAll<HTMLInputElement>('.task-select:checked')).map((input) => input.value) : [];
      void this.history.setSessionTaskBindings(sessionId, ids).then(() => {
        const button = document.getElementById('taskBtn');
        if (button) button.title = `管理当前会话任务（已绑定 ${ids.length} 项）`;
      });
    });
    document.getElementById('task-cleanup-button')?.addEventListener('click', async () => {
      const input = document.getElementById('task-cleanup-days') as HTMLInputElement | null;
      const rawDays = input?.value.trim() ?? '';
      const days = Number(rawDays);
      if (!rawDays || !Number.isInteger(days) || days < 0) return;
      const confirmed = await this.dialog.show({
        type: 'confirm', title: '清理历史任务',
        content: `确定删除创建时间早于 ${days} 天的所有任务？此操作不可撤销。`,
        confirmText: '删除', cancelText: '取消',
      });
      if (!confirmed) return;
      void (async () => {
        const active = await this.history.getCurrentTaskPlan();
        if (active && active.createdAt < Date.now() - days * 24 * 60 * 60 * 1000) this.activeResponseController?.abort();
        return this.history.deleteTasksOlderThan(days);
      })().then((count) => {
        this.dialog.close(); return this.dialog.show({ type: 'alert', title: '任务清理完成', content: `已删除 ${count} 条任务记录。` });
      }).then(() => this.showTaskPanel());
    });
    // 执行记录按需展开加载，不阻塞任务列表首屏。
    document.querySelectorAll<HTMLDetailsElement>('.task-entry details').forEach((details) => details.addEventListener('toggle', () => {
      if (!details.open) return;
      const container = details.querySelector<HTMLElement>('.task-trace');
      const id = container?.dataset['taskTrace']; if (!container || !id || container.dataset['loaded']) return;
      container.dataset['loaded'] = 'true';
      void this.history.getTaskExecutionTrace(id).then((events) => {
        if (panelSeq !== this.taskPanelSeq || !container.isConnected) return;
        container.textContent = events.length ? events.map((event) => `${new Date(event.timestamp).toLocaleString('zh-CN')} · ${event.success ? '成功' : '失败'} · ${event.toolName}：${event.detail}`).join(String.fromCharCode(10)) : '暂无执行记录';
      });
    }));
  }

  /** 每次搜索都从持久化存储读取，避免记忆写入后继续使用打开面板时的旧列表。 */
  private async searchMemoryEntries(
    query: string,
    excludedIds: ReadonlySet<string>,
  ): Promise<{ entries: Awaited<ReturnType<MemoryPlugin['listEntries']>>; matches: Awaited<ReturnType<MemoryPlugin['listEntries']>> }> {
    if (!this.memoryPlugin) return { entries: [], matches: [] };
    const entries = await this.memoryPlugin.listEntries();
    const searchTerms = query.match(/[\p{Script=Han}]{2,}|[a-z0-9_-]{3,}/giu) ?? [query];
    const matches = entries.filter((entry) => !excludedIds.has(entry.id)
      && searchTerms.some((term) => `${entry.title} ${entry.summary}`.toLocaleLowerCase().includes(term)));
    return { entries, matches };
  }

  private async showMemoryPanel(): Promise<void> {
    const panelSeq = ++this.memoryPanelSeq;
    const sessionId = this.history.getCurrentSession()?.sessionId;
    if (!sessionId || !this.memoryPlugin || !this.memoryBindings) {
      await this.dialog.show({ type: 'alert', title: '记忆不可用', content: '当前记忆服务尚未就绪。' });
      return;
    }

    let boundIds: string[];
    let entries: Awaited<ReturnType<MemoryPlugin['listEntries']>>;
    try {
      [boundIds, entries] = await Promise.all([
        this.memoryBindings.list(sessionId), this.memoryPlugin.listEntries(),
      ]);
    } catch (error) {
      await this.dialog.show({ type: 'alert', title: '记忆读取失败', content: error instanceof Error ? error.message : '暂时无法读取记忆。' });
      return;
    }

    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const bound = boundIds.map((id) => byId.get(id)).filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
    const memoryButton = document.getElementById('memoryBtn');
    if (memoryButton) memoryButton.title = `管理当前会话记忆（已绑定 ${bound.length} 条）`;
    const boundSet = new Set(boundIds);
    let candidates: Array<{ id: string; title: string; summary: string; characterCount: number }> = [];

    const renderEntry = (entry: { id: string; title: string; summary: string; characterCount: number }, kind: 'bound' | 'candidate', meta?: string): string => {
      const wrapper = kind === 'candidate' ? 'label' : 'div';
      const isBound = boundSet.has(entry.id);
      return `
      <${wrapper} class="memory-entry">
        ${kind === 'candidate' ? `<input type="checkbox" class="memory-select" value="${this.escapeHtml(entry.id)}" ${isBound ? 'disabled' : ''}>` : ''}
        <span class="memory-entry__body"><strong>${this.escapeHtml(entry.title)}</strong>
        <span class="memory-entry__summary">${this.escapeHtml(entry.summary)}</span>
        <span class="memory-entry__count">${entry.characterCount.toLocaleString('zh-CN')} 字符${meta ? ` · ${this.escapeHtml(meta)}` : ''}${isBound ? ' · 已绑定' : ''}</span></span>
        ${kind === 'bound' ? `<button type="button" class="memory-unbind" data-memory-id="${this.escapeHtml(entry.id)}">解绑</button>` : ''}
      </${wrapper}>`;
    };

    const defaultTab = this.defaultMemoryTab(bound.length);
    const tabState = (tab: string): string => tab === defaultTab ? ' is-active' : '';
    const tabSelected = (tab: string): string => String(tab === defaultTab);
    const content = `<div class="memory-panel">
      <div class="memory-tabs" role="tablist" aria-label="记忆分类">
        <button type="button" class="memory-tab${tabState('bound')}" data-memory-tab="bound" role="tab" aria-selected="${tabSelected('bound')}">已绑定（${bound.length}）</button>
        <button type="button" class="memory-tab${tabState('recent')}" data-memory-tab="recent" role="tab" aria-selected="${tabSelected('recent')}">最近使用</button>
        <button type="button" class="memory-tab" data-memory-tab="recommended" role="tab" aria-selected="false">推荐记忆</button>
        <button type="button" class="memory-tab" data-memory-tab="library" role="tab" aria-selected="false">记忆库</button>
      </div>
      <section class="memory-tab-panel${tabState('bound')}" data-memory-panel="bound" role="tabpanel">
        ${bound.length ? bound.map((entry) => renderEntry(entry, 'bound')).join('') : '<p class="memory-empty">当前会话还没有绑定记忆</p>'}
      </section>
      <section class="memory-tab-panel${tabState('recent')}" data-memory-panel="recent" role="tabpanel">
        <p class="memory-help">按最近使用时间从新到旧展示其他会话用过的记忆；勾选后确认绑定，不会自动加载。</p>
        <div id="memory-recent"><p class="memory-empty">正在读取最近使用的记忆…</p></div>
      </section>
      <section class="memory-tab-panel" data-memory-panel="recommended" role="tabpanel">
        <p class="memory-help">根据当前会话内容推荐；推荐不会自动加载。</p>
        <div id="memory-recommendations"><p class="memory-empty">正在分析当前会话，查找相关记忆…</p></div>
      </section>
      <section class="memory-tab-panel" data-memory-panel="library" role="tabpanel">
        <input id="memory-search" type="search" placeholder="输入项目名、主题或关键词"><div id="memory-search-results"></div>
      </section>
      <div class="memory-total">已选择 <span id="memory-selected-count">0</span> 条 · <span id="memory-selected-chars">0</span> 字符</div>
    </div>`;
    void this.dialog.show({ type: 'custom', title: '会话记忆', content, buttons: [{ id: 'close', text: '关闭' }, { id: 'bind', text: '确认绑定' }] });
    document.querySelectorAll<HTMLButtonElement>('.memory-tab').forEach((tab) => tab.addEventListener('click', () => {
      const selectedTab = tab.dataset['memoryTab'];
      document.querySelectorAll<HTMLButtonElement>('.memory-tab').forEach((item) => {
        const active = item === tab;
        item.classList.toggle('is-active', active);
        item.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll<HTMLElement>('.memory-tab-panel').forEach((panel) => {
        panel.classList.toggle('is-active', panel.dataset['memoryPanel'] === selectedTab);
      });
    }));

    const updateTotal = (): void => {
      const panel = document.querySelector<HTMLElement>('.memory-panel');
      if (!panel) return;
      const selected = Array.from(panel.querySelectorAll<HTMLInputElement>('.memory-select:checked'));
      const selectedEntries = [...new Set(selected.map((input) => input.value))]
        .map((id) => byId.get(id)).filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
      const count = panel.querySelector<HTMLElement>('#memory-selected-count');
      const chars = panel.querySelector<HTMLElement>('#memory-selected-chars');
      if (count) count.textContent = String(selectedEntries.length);
      if (chars) chars.textContent = selectedEntries.reduce((sum, entry) => sum + entry.characterCount, 0).toLocaleString('zh-CN');
      const bind = document.querySelector<HTMLButtonElement>('.web-dialog__btn[data-btn-id="bind"]');
      if (bind) bind.disabled = selectedEntries.length === 0;
    };

    document.querySelectorAll<HTMLButtonElement>('.memory-unbind').forEach((button) => button.addEventListener('click', () => {
      const id = button.dataset['memoryId'];
      if (!id) return;
      this.dialog.close();
      void this.memoryBindings!.unbind(sessionId, id).then(() => this.showMemoryPanel());
    }));

    const search = document.getElementById('memory-search') as HTMLInputElement | null;
    let searchSeq = 0;
    search?.addEventListener('input', () => {
      const query = search.value.trim().toLocaleLowerCase();
      const results = document.getElementById('memory-search-results');
      if (!results) return;
      const currentSeq = ++searchSeq;
      results.textContent = '';
      if (!query) return;
      // 各入口允许重复展示；已绑定状态在条目上标识。
      void this.searchMemoryEntries(query, new Set()).then(({ entries: latestEntries, matches }) => {
        if (currentSeq !== searchSeq || !results.isConnected) return;
        byId.clear();
        latestEntries.forEach((entry) => byId.set(entry.id, entry));
        for (const entry of matches.slice(0, 12)) {
          const label = document.createElement('label');
          label.className = 'memory-entry memory-entry--search';
          const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.className = 'memory-select'; checkbox.value = entry.id;
          const isBound = boundSet.has(entry.id); checkbox.disabled = isBound;
          checkbox.addEventListener('change', updateTotal);
          const body = document.createElement('span'); body.className = 'memory-entry__body';
          const title = document.createElement('strong'); title.textContent = entry.title;
          const summary = document.createElement('span'); summary.className = 'memory-entry__summary'; summary.textContent = entry.summary;
          const count = document.createElement('span'); count.className = 'memory-entry__count'; count.textContent = `${entry.characterCount.toLocaleString('zh-CN')} 字符${isBound ? ' · 已绑定' : ''}`;
          body.append(title, summary, count); label.append(checkbox, body); results.append(label);
        }
        updateTotal();
      }).catch((error: unknown) => {
        if (currentSeq !== searchSeq || !results.isConnected) return;
        results.textContent = error instanceof Error ? `读取记忆失败：${error.message}` : '读取记忆失败';
      });
    });

    const bindButton = document.querySelector<HTMLButtonElement>('.web-dialog__btn[data-btn-id="bind"]');
    bindButton?.addEventListener('click', () => {
      const panel = document.querySelector<HTMLElement>('.memory-panel');
      const ids = panel ? Array.from(panel.querySelectorAll<HTMLInputElement>('.memory-select:checked')).map((input) => input.value) : [];
      void this.memoryBindings!.bind(sessionId, ids).then(async () => {
        const count = (await this.memoryBindings!.list(sessionId)).length;
        const button = document.getElementById('memoryBtn');
        if (button) button.title = `管理当前会话记忆（已绑定 ${count} 条）`;
      });
    });
    updateTotal();

    // 弹层先打开，再异步读取最近使用与模型推荐，避免等待阻塞用户查看/解绑已绑定记忆。
    const [recent, recommendations] = await Promise.all([
      this.recentMemoryEntries(sessionId).catch(() => []),
      this.recommendMemoryEntries(sessionId).catch(() => []),
    ]);
    const recentContainer = document.getElementById('memory-recent');
    const recommendationContainer = document.getElementById('memory-recommendations');
    if (panelSeq !== this.memoryPanelSeq || !recentContainer || !recommendationContainer) return; // 用户已关闭弹层或打开了更新的记忆弹层
    recentContainer.innerHTML = recent.length
      ? recent.map((entry) => renderEntry(entry, 'candidate', `${entry.sourceTitle} · ${this.formatTime(entry.updatedAt)}`)).join('')
      : '<p class="memory-empty">暂无其他会话最近使用过的记忆</p>';
    recentContainer.querySelectorAll<HTMLInputElement>('.memory-select').forEach((input) => input.addEventListener('change', updateTotal));
    // 推荐列表优先展示未绑定条目；已绑定条目仍保留在列表中。
    candidates = [...recommendations].sort((a, b) => Number(boundSet.has(a.id)) - Number(boundSet.has(b.id)));
    recommendationContainer.innerHTML = candidates.length
      ? candidates.map((entry) => renderEntry(entry, 'candidate')).join('')
      : '<p class="memory-empty">暂未找到明显相关的记忆</p>';
    recommendationContainer.querySelectorAll<HTMLInputElement>('.memory-select').forEach((input) => input.addEventListener('change', updateTotal));
    updateTotal();
  }

  private buildMemoryBuiltinCard(): HTMLElement {
    const card = document.createElement('section');
    card.className = 'plugin-card';
    card.style.cssText = 'padding:14px;margin-top:12px;border:1px solid #e5e3ef;border-radius:10px;background:#fff;';
    const heading = document.createElement('div');
    heading.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;';
    const title = document.createElement('strong');
    title.textContent = '🧠 记忆';
    const state = document.createElement('span');
    state.style.cssText = 'font-size:12px;color:#777;';
    state.textContent = this.memoryPlugin ? '已启用 · 本地存储' : '不可用';
    heading.append(title, state);
    card.appendChild(heading);

    const description = document.createElement('p');
    description.textContent = '由用户指令控制读取与保存。记忆保存在当前浏览器，不会自动加载；可导出备份或从 JSON 文件导入。';
    description.style.cssText = 'margin:8px 0 12px;color:#777;font-size:12px;line-height:1.6;';
    card.appendChild(description);

    const feedback = document.createElement('p');
    feedback.style.cssText = 'min-height:18px;margin:8px 0 0;font-size:12px;line-height:1.5;color:#555;overflow-wrap:anywhere;';
    card.appendChild(feedback);

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:12px;';
    card.appendChild(actions);
    const makeButton = (label: string): HTMLButtonElement => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.disabled = !this.memoryPlugin;
      button.style.cssText = 'padding:8px 12px;border:1px solid #ddd;border-radius:7px;background:#fff;color:#555;font-size:12px;cursor:pointer;';
      actions.appendChild(button);
      return button;
    };
    const exportButton = makeButton('导出记忆');
    const importButton = makeButton('导入记忆');
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.json,application/json';
    fileInput.hidden = true;
    card.appendChild(fileInput);

    exportButton.addEventListener('click', () => {
      const memory = this.memoryPlugin;
      if (!memory) return;
      exportButton.disabled = true;
      feedback.textContent = '正在导出记忆…';
      void memory.exportData().then(async (data) => {
        const result = await this.exporter.exportJSON(data, 'weiqi-memory.json');
        if (!result.success) throw new Error(result.error ?? '导出失败');
        feedback.textContent = '记忆已导出。请妥善保管备份文件。';
      }).catch((error: unknown) => {
        feedback.textContent = error instanceof Error ? error.message : String(error);
      }).finally(() => { exportButton.disabled = false; });
    });

    importButton.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      const memory = this.memoryPlugin;
      if (!file || !memory) return;
      importButton.disabled = true;
      void file.text().then(async (raw) => {
        let data: unknown;
        try { data = JSON.parse(raw) as unknown; }
        catch { throw new Error('文件不是有效的 JSON'); }
        const confirmed = await this.dialog.show({
          type: 'confirm', title: '导入记忆',
          content: '导入记忆将替换当前浏览器中的全部记忆，建议先导出备份。确定继续吗？',
          confirmText: '替换并导入', cancelText: '取消',
        });
        if (!confirmed) {
          feedback.textContent = '已取消导入。';
          return;
        }
        await memory.importData(data);
        feedback.textContent = '记忆导入成功。';
      }).catch((error: unknown) => {
        feedback.textContent = error instanceof Error ? error.message : String(error);
      }).finally(() => {
        fileInput.value = '';
        importButton.disabled = false;
      });
    });
    return card;
  }

  /** 在线插件标签：当前源 + 插件列表。browse 走网络，用 seq 防竞态 */
  private async refreshOnlinePanel(body: HTMLElement, seq: number, noStore: boolean): Promise<void> {
    body.replaceChildren();
    const catalog = this.catalog;
    if (!catalog) {
      body.appendChild(this.pluginPanelMessage('插件系统未就绪，在线插件不可用。'));
      this.applyFlash(body);
      return;
    }
    body.appendChild(this.pluginPanelMessage('正在读取插件源…'));

    let result: CatalogBrowseResult;
    let source: CatalogSource;
    try {
      [result, source] = await Promise.all([catalog.browse(noStore), catalog.currentSource()]);
    } catch (error) {
      if (seq !== this.pluginPanelSeq || !body.isConnected) return;
      body.replaceChildren();
      body.appendChild(this.pluginPanelMessage(
        `读取插件源失败：${error instanceof Error ? error.message : String(error)}`,
      ));
      this.applyFlash(body);
      return;
    }
    if (seq !== this.pluginPanelSeq || !body.isConnected) return;
    if (document.getElementById('pluginPanelBody') !== body) return;

    body.replaceChildren();
    for (const failure of result.failures) {
      const tip = this.pluginPanelMessage(`源不可达：${failure.reason}`);
      tip.style.color = '#c23b3b';
      body.appendChild(tip);
    }
    body.appendChild(this.buildSourceManager(catalog, source));

    // 插件管理里只显示插件：type: tool 是声明镜像（执行器由宿主内置）。
    const plugins = result.entries.filter((e) => e.kind === 'plugin');
    if (plugins.length === 0) {
      body.appendChild(this.pluginPanelMessage(
        result.failures.length > 0
          ? '暂时没有可显示的插件。'
          : '当前源里没有插件。',
      ));
    } else {
      const present: ExtensionCategory[] = [];
      for (const entry of plugins) {
        const card = this.buildCatalogCard(entry, catalog);
        const category = pluginCategory(entry.pointId, entry.category);
        card.dataset['category'] = category;
        card.dataset['panelKey'] = `online:${entry.resourceId}`;
        present.push(category);
        body.appendChild(card);
      }
      const bar = document.getElementById('pluginPanelCategories');
      if (bar) {
        this.buildCategoryBar(bar, present, this.pluginCategoryFilter, (next) => {
          this.pluginCategoryFilter = next;
          this.selectPluginCategory(next);
        });
      }
      this.applyCategoryFilter(body, this.pluginCategoryFilter);
    }
    this.applyFlash(body);
    if (noStore) {
      body.prepend(this.pluginPanelMessage('已重新读取在线源（忽略浏览器缓存）'));
    }
  }

  /**
   * 当前源面板：默认只显示一行「当前源 + 地址」，点「修改」展开配置。
   * 单源模型：替换当前源 / 恢复官方默认，没有「添加源」、没有多源列表。
   */
  private buildSourceManager(catalog: PluginCatalogService, source: CatalogSource): HTMLElement {
    const box = document.createElement('div');
    box.className = 'plugin-panel__sources';

    const head = document.createElement('div');
    head.className = 'plugin-panel__sources-head';
    const info = document.createElement('span');
    info.className = 'plugin-panel__source-current';
    info.textContent = source.official ? `官方 · ${source.url}` : source.url;
    const editBtn = this.pluginAction('修改', () => {
      config.hidden = !config.hidden;
      editBtn.textContent = config.hidden ? '修改' : '收起';
      if (!config.hidden) input.focus();
    }, 'plugin-panel__primary');
    // 手动刷新放在「修改」右侧：重读在线源并绕过浏览器/CDN 的 HTTP 缓存。
    // 源面板只在「在线」标签渲染，天然只在该标签出现；body 每次 refresh 重建，
    // 「正在读取插件源…」那行已承担 loading 反馈，无需单独维护按钮禁用态。
    const refreshBtn = this.pluginAction('刷新', () => {
      void this.refreshPluginPanel(true);
    });
    refreshBtn.title = '忽略浏览器缓存，重新读取在线源';
    head.appendChild(info);
    head.appendChild(editBtn);
    head.appendChild(refreshBtn);
    box.appendChild(head);

    const config = document.createElement('div');
    config.className = 'plugin-panel__source-config';
    config.hidden = true;

    const row = document.createElement('div');
    row.className = 'plugin-panel__source-add';
    const input = document.createElement('input');
    input.type = 'url';
    input.value = source.url;
    input.className = 'plugin-panel__source-input';
    const saveBtn = this.pluginAction('保存', () => {
      const raw = input.value.trim();
      if (!raw) return;
      void (async () => {
        try {
          await catalog.setSource(raw);
          this.pluginPanelFlash = { text: '插件源已更新', error: false };
          await this.refreshPluginPanel();
        } catch (error) {
          this.showPluginError(`保存失败：${error instanceof Error ? error.message : String(error)}`);
        }
      })();
    }, 'plugin-panel__primary');
    row.appendChild(input);
    row.appendChild(saveBtn);
    config.appendChild(row);

    if (!source.official) {
      const resetBtn = this.pluginAction('恢复官方默认源', () => {
        void (async () => {
          try {
            await catalog.resetSource();
            this.pluginPanelFlash = { text: '已恢复官方默认源', error: false };
            await this.refreshPluginPanel();
          } catch (error) {
            this.showPluginError(`恢复失败：${error instanceof Error ? error.message : String(error)}`);
          }
        })();
      });
      config.appendChild(resetBtn);
    }

    const hint = document.createElement('div');
    hint.className = 'plugin-panel__sources-hint';
    hint.textContent = '自定义源内容未经官方审核，安装前可查看源码；官方源由仓库 git 权限发布。';
    config.appendChild(hint);

    box.appendChild(config);
    return box;
  }

  /** 在线条目卡片。安装/更新按钮只在 new / update 时出现；成功后切本地页 */
  private buildCatalogCard(entry: CatalogEntry, catalog: PluginCatalogService): HTMLElement {
    const card = document.createElement('div');
    card.className = 'plugin-panel__card';

    const head = document.createElement('div');
    head.className = 'plugin-panel__head';
    const name = document.createElement('span');
    name.className = 'plugin-panel__name';
    name.textContent = entry.name;
    this.appendCategoryBadge(head, pluginCategory(entry.pointId, entry.category));
    const state = document.createElement('span');
    state.className = 'plugin-panel__state';
    const stateText: Record<CatalogEntry['state'], string> = {
      new: '未安装', update: '有更新', installed: '已安装',
      incompatible: '不兼容', unavailable: '不可用', 'tool-only': '仅声明',
    };
    state.textContent = stateText[entry.state];
    if (entry.state === 'installed' || entry.state === 'update') {
      state.classList.add('plugin-panel__state--on');
    }
    head.appendChild(name);
    head.appendChild(state);
    card.appendChild(head);

    const desc = document.createElement('div');
    desc.className = 'plugin-panel__intent';
    if (entry.reason !== undefined) {
      desc.textContent = entry.reason;
      desc.style.color = '#c23b3b';
    } else {
      desc.textContent = entry.summary;
    }
    if (entry.cached && desc.textContent !== '') {
      desc.textContent = `${desc.textContent}（离线缓存）`;
    }
    card.appendChild(desc);

    const actions = document.createElement('div');
    actions.className = 'plugin-panel__actions';

    // 远程源码与本地工件一样只用 textContent 展示，绝不拼进 innerHTML
    if (entry.kind === 'plugin' && entry.remoteCode !== undefined) {
      const viewBtn = this.pluginAction('查看', () => {
        const existing = card.querySelector('.plugin-panel__code');
        if (existing) {
          existing.remove();
          viewBtn.textContent = '查看';
          return;
        }
        const pre = document.createElement('pre');
        pre.className = 'plugin-panel__code';
        pre.textContent = entry.remoteCode ?? '';
        card.appendChild(pre);
        viewBtn.textContent = '收起';
      });
      actions.appendChild(viewBtn);
      const copyBtn = this.pluginAction('复制', () =>
        void this.copyPluginText(entry.remoteCode ?? '', copyBtn));
      actions.appendChild(copyBtn);
    }

    const installable = entry.kind === 'plugin'
      && (entry.state === 'new' || entry.state === 'update');
    if (installable) {
      const label = entry.state === 'update' ? '更新' : '安装';
      const btn = this.pluginAction(label, () => {
        void (async () => {
          btn.disabled = true;
          btn.textContent = '处理中…';
          try {
            const out = await catalog.install(entry);
            const text = out.warning === undefined
              ? out.message
              : `${out.message}（${out.warning}）`;
            this.pluginPanelFlash = { text, error: !out.ok };
            if (out.ok) {
              // 安装 / 更新一律落到「本地插件」标签页（2026-11-21 决策）：
              // 用户刚装完/更新完，要看到的是本地工件的状态（启停、版本、源码），
              // 不是在线源里那条已经变状态的条目。切页与定位分开：
              // catalog.install() 的 installed / updated / unchanged 正常都带 artifact，
              // 万一没有也仍然切到本地页，只是没法高亮某一张卡片（applyPanelFocus
              // 找不到目标会静默跳过），绝不退回在线页。
              this.pluginPanelTab = 'local';
              // 若用户此前在按分类筛选，刚装的条目可能不属于当前标签 → 回「全部」，
              // 否则跳过去后卡片被隐藏、applyPanelFocus 找不到可见目标（2026-11-21 决策的延续）。
              this.pluginCategoryFilter = CATEGORY_ALL;
              if (out.artifact !== undefined) {
                this.pluginPanelFocus = out.action === 'installed'
                  // 新装工件由 install() 建为 enabled:false：额外给一条醒目提示，
                  // 让用户明确「还需手动启用」，不能当成装完就生效。
                  ? { key: `local:${out.artifact.id}`, enableHint: true }
                  : { key: `local:${out.artifact.id}` };
              }
            }
            // 新装/更新的是停用工件，启用集合可能变化（更新会换工件）：重建算子表快照。
            if (out.ok) await this.refreshOperatorRegistry();
            await this.refreshPluginPanel();
          } catch (error) {
            btn.disabled = false;
            btn.textContent = label;
            this.showPluginError(`操作失败：${error instanceof Error ? error.message : String(error)}`);
          }
        })();
      }, 'plugin-panel__primary');
      actions.appendChild(btn);
    } else if (entry.kind === 'plugin') {
      const disabled = this.pluginAction(
        entry.state === 'installed' ? '已安装' : '不可安装',
        () => { /* 状态不允许安装 */ },
      );
      disabled.disabled = true;
      actions.appendChild(disabled);
    }
    // type: tool 的声明镜像不提供任何安装按钮
    card.appendChild(actions);
    return card;
  }

  /**
   * 点分类标签：只切换当前 body 里卡片的可见性 + 重绘标签条选中态。
   * **不重新 browse**：筛选是纯前端行为，点一下标签不该再去打在线源、
   * 也不该让列表闪一次「正在读取…」。卡片上的 data-category 在渲染时已写好。
   */
  private selectPluginCategory(next: CategoryFilter): void {
    this.pluginCategoryFilter = next;
    this.applyCategorySelection('pluginPanelCategories', 'pluginPanelBody', next,
      (n) => this.selectPluginCategory(n));
  }

  private selectSkillCategory(next: CategoryFilter): void {
    this.skillCategoryFilter = next;
    this.applyCategorySelection('skillPanelCategories', 'skillPanelBody', next,
      (n) => this.selectSkillCategory(n));
  }

  private applyCategorySelection(
    barId: string, bodyId: string, next: CategoryFilter,
    onSelect: (n: CategoryFilter) => void,
  ): void {
    const body = document.getElementById(bodyId);
    const bar = document.getElementById(barId);
    if (!body) return;
    const present: ExtensionCategory[] = [];
    body.querySelectorAll<HTMLElement>('.plugin-panel__card').forEach((card) => {
      const c = normalizeCategory(card.dataset['category']);
      if (c !== undefined && !present.includes(c)) present.push(c);
      card.hidden = false;
    });
    if (bar) this.buildCategoryBar(bar, present, next, onSelect);
    this.applyCategoryFilter(body, next);
  }

  /**
   * 分类标签条：「全部 + 本列表实际出现的分类」，单选、默认全部。
   * 只展示列表里已经存在的分类（不摆一排永远点不出东西的空标签）；
   * 从未分类兜底推导出来的标签也照常可筛。计数按本次渲染的条目算。
   */
  private buildCategoryBar(
    container: HTMLElement,
    present: readonly ExtensionCategory[],
    current: CategoryFilter,
    onSelect: (next: CategoryFilter) => void,
  ): void {
    container.replaceChildren();
    const seen = new Set<ExtensionCategory>();
    const ordered: ExtensionCategory[] = [];
    for (const c of EXTENSION_CATEGORIES) {
      if (present.includes(c) && !seen.has(c)) { seen.add(c); ordered.push(c); }
    }
    // 当前筛选值若因列表变化不再存在，仍保留按钮：让用户能点回「全部」，
    // 而不是卡在一个看不见的筛选状态里。
    if (current !== CATEGORY_ALL && !seen.has(current)) ordered.unshift(current);
    const makeBtn = (label: string, value: CategoryFilter): HTMLButtonElement => {
      const btn = this.pluginAction(label, () => onSelect(value), 'plugin-panel__category');
      btn.dataset['category'] = value;
      if (value === current) btn.classList.add('plugin-panel__category--active');
      return btn;
    };
    container.appendChild(makeBtn('全部', CATEGORY_ALL));
    for (const c of ordered) container.appendChild(makeBtn(c, c));
  }

  /** 卡片头部的小分类标签：纯展示，textContent 防注入 */
  private appendCategoryBadge(head: HTMLElement, category: ExtensionCategory): void {
    const tag = document.createElement('span');
    tag.className = 'plugin-panel__category-tag';
    tag.textContent = category;
    head.appendChild(tag);
  }

  /** 按当前筛选隐藏不匹配的卡片；只对 .plugin-panel__card 生效，
   *  源管理器 / flash / enable-hint / 空态提示一律不动。 */
  private applyCategoryFilter(body: HTMLElement, selected: CategoryFilter): void {
    if (selected === CATEGORY_ALL) return;
    body.querySelectorAll<HTMLElement>('.plugin-panel__card').forEach((card) => {
      if (card.dataset['category'] !== selected) card.hidden = true;
    });
  }

  /** 一次性操作反馈：随下一次面板渲染出现，随后清空 */
  private applyFlash(body: HTMLElement): void {
    const flash = this.pluginPanelFlash;
    this.pluginPanelFlash = undefined;
    if (flash !== undefined) {
      const tip = this.pluginPanelMessage(flash.text);
      if (flash.error) tip.style.color = '#c23b3b';
      body.prepend(tip);
    }
    // 跟着本次渲染一起消费定位目标（每条渲染完成路径都会走到这里）。
    const focus = this.pluginPanelFocus;
    this.pluginPanelFocus = undefined;
    if (focus !== undefined) this.applyPanelFocus(body, focus);
  }

  /**
   * 操作后定位回条目：按 data-panel-key 找到卡片、加高亮并滚到可见处。
   * 高亮保留到下一次刷新（DOM 重建自然清除），不设定时消失的魔法常数。
   * 新装插件（enableHint）另在列表顶部插一条醒目提示，明确「默认停用、需手动启用」。
   */
  private applyPanelFocus(body: HTMLElement, focus: PanelFocus): void {
    if (focus.revealCategory !== undefined) {
      this.selectSkillCategory(focus.revealCategory);
    }
    if (focus.enableHint === true) {
      const hint = document.createElement('div');
      hint.className = 'plugin-panel__enable-hint';
      hint.textContent = '⚠ 插件已安装，但默认停用、不会生效。请在下方高亮的「本地插件」条目点「启用」后才会运行。';
      body.prepend(hint);
    }
    let target: HTMLElement | undefined;
    body.querySelectorAll<HTMLElement>('.plugin-panel__card').forEach((card) => {
      if (target === undefined && card.dataset['panelKey'] === focus.key) target = card;
    });
    if (target === undefined) return; // 条目已被删掉：无可定位，静默跳过
    target.classList.add('plugin-panel__card--focus');
    // jsdom 等无布局环境不实现 scrollIntoView，调用前先探测，避免刷新逻辑被一个 TypeError 带崩。
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'center' });
    }
  }

  private pluginPanelMessage(text: string): HTMLElement {
    const div = document.createElement('div');
    div.className = 'plugin-panel__empty';
    div.textContent = text;
    return div;
  }

  private pluginAction(label: string, onClick: () => void, extraClass = ''): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    if (extraClass) btn.className = extraClass;
    btn.addEventListener('click', onClick);
    return btn;
  }

  private buildPluginCard(artifact: PluginArtifact, plugin: PluginSystem): HTMLElement {
    const card = document.createElement('div');
    card.className = 'plugin-panel__card';

    const head = document.createElement('div');
    head.className = 'plugin-panel__head';
    const name = document.createElement('span');
    name.className = 'plugin-panel__name';
    name.textContent = artifact.name;
    this.appendCategoryBadge(head, pluginCategory(artifact.pointId, artifact.category));
    const state = document.createElement('span');
    state.className = `plugin-panel__state${artifact.enabled ? ' plugin-panel__state--on' : ''}`;
    state.textContent = artifact.enabled ? '已启用' : '停用';
    head.appendChild(name);
    head.appendChild(state);
    card.appendChild(head);

    const meta = document.createElement('div');
    meta.className = 'plugin-panel__meta';
    meta.textContent = `${artifact.id} · ${artifact.pointId} · v${artifact.version} · ${this.formatTime(artifact.updatedAt)}`;
    card.appendChild(meta);

    const intent = document.createElement('div');
    intent.className = 'plugin-panel__intent';
    intent.textContent = artifact.intent;
    card.appendChild(intent);

    const actions = document.createElement('div');
    actions.className = 'plugin-panel__actions';

    const viewBtn = this.pluginAction('查看', () => {
      const existing = card.querySelector('.plugin-panel__code');
      if (existing) {
        existing.remove();
        viewBtn.textContent = '查看';
        return;
      }
      const pre = document.createElement('pre');
      pre.className = 'plugin-panel__code';
      pre.textContent = artifact.code; // 完整源码，textContent 防注入
      card.appendChild(pre);
      viewBtn.textContent = '收起';
    });
    actions.appendChild(viewBtn);

    const copyBtn = this.pluginAction('复制', () => void this.copyPluginText(artifact.code, copyBtn));
    actions.appendChild(copyBtn);

    // 在线安装件的本地 id 由资源仓事实决定，只读、不能改名；只给自建件显示入口。
    if (artifact.catalogRef === undefined) {
      actions.appendChild(this.pluginAction('改 ID', () => {
        this.inlineRenameRow(
          actions, artifact.id,
          async (newId) => {
            await plugin.renameArtifact(artifact.id, newId);
            await this.refreshOperatorRegistry();
            this.pluginPanelFocus = { key: `local:${newId}` };
            await this.refreshPluginPanel();
          },
          (message) => this.showPluginError(`改 ID 失败：${message}`),
          () => void this.refreshPluginPanel(),
        );
      }));
    }

    const toggleBtn = this.pluginAction(artifact.enabled ? '停用' : '启用', () => {
      void (async () => {
        try {
          await plugin.artifacts.setEnabled(artifact.id, !artifact.enabled);
          // 插件算子来自「已启用」工件：启停后重建算子表快照，让 workflow 节点
          // 立刻按新的白名单命中/未命中（稳定代理引用不变，用例无需重建）。
          await this.refreshOperatorRegistry();
          // 刷新后面板会重建 DOM，定位回这个条目，别让用户从头找。
          this.pluginPanelFocus = { key: `local:${artifact.id}` };
          await this.refreshPluginPanel();
        } catch (error) {
          this.showPluginError(`操作失败：${error instanceof Error ? error.message : String(error)}`);
        }
      })();
    });
    actions.appendChild(toggleBtn);

    // 删除走内联二次确认：不嵌套 dialog（WebDialog 是单例）、不依赖 window.confirm
    actions.appendChild(this.pluginAction('删除', () => {
      actions.replaceChildren();
      const tip = document.createElement('span');
      tip.textContent = '确认删除该插件？';
      tip.style.cssText = 'color:#c23b3b;font-size:12px;align-self:center;';
      actions.appendChild(tip);
      actions.appendChild(this.pluginAction('确认删除', () => {
        void (async () => {
          try {
            await plugin.artifacts.remove(artifact.id);
            await this.refreshOperatorRegistry();
            await this.refreshPluginPanel();
          } catch (error) {
            this.showPluginError(`删除失败：${error instanceof Error ? error.message : String(error)}`);
          }
        })();
      }, 'plugin-panel__danger'));
      actions.appendChild(this.pluginAction('取消', () => void this.refreshPluginPanel()));
    }, 'plugin-panel__danger'));

    card.appendChild(actions);
    return card;
  }

  private async copyPluginText(text: string, btn: HTMLButtonElement): Promise<void> {
    const original = btn.textContent ?? '复制';
    const done = (): void => {
      btn.textContent = '已复制';
      setTimeout(() => { btn.textContent = original; }, 2000);
    };
    try {
      await navigator.clipboard.writeText(text);
      done();
    } catch {
      // 非安全上下文 / WebView 兑底：textarea + execCommand
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try { document.execCommand('copy'); } catch { /* 克隆失败也给出反馈 */ }
      textarea.remove();
      done();
    }
  }

  /**
   * 内联「改 ID」输入行：与删除二次确认同款（actions.replaceChildren()），
   * 不嵌套单例 WebDialog、不依赖 window.confirm。
   * onSave 只负责落库；调用方各自处理刷新 / focus / 错误展示。
   */
  private inlineRenameRow(
    actions: HTMLElement, currentId: string,
    onSave: (newId: string) => Promise<void>,
    onError: (message: string) => void,
    onCancel: () => void,
  ): void {
    actions.replaceChildren();
    const tip = document.createElement('span');
    tip.textContent = '新 ID：';
    tip.style.cssText = 'font-size:12px;align-self:center;';
    const input = document.createElement('input');
    input.type = 'text';
    input.value = currentId;
    input.className = 'plugin-panel__source-input';
    input.setAttribute('aria-label', '新的发布用 id');
    const save = this.pluginAction('保存', () => {
      void (async () => {
        const raw = input.value.trim();
        if (!isValidResourceId(raw)) {
          onError(`id 不合法：${RESOURCE_ID_HINT}。这条规则与 weiqi-assets 资源仓一致。`);
          return;
        }
        const newId = normalizeResourceId(raw);
        if (newId === currentId) {
          onError('新 id 与当前相同，无需改动。');
          return;
        }
        try {
          await onSave(newId);
        } catch (error) {
          onError(error instanceof Error ? error.message : String(error));
        }
      })();
    }, 'plugin-panel__primary');
    const cancel = this.pluginAction('取消', onCancel);
    actions.append(tip, input, save, cancel);
    input.focus();
    input.select();
  }

  private showPluginError(message: string): void {
    const body = document.getElementById('pluginPanelBody')
      ?? document.getElementById('pluginPanelRoot');
    if (!body) return;
    const tip = document.createElement('div');
    tip.className = 'plugin-panel__empty';
    tip.style.color = '#c23b3b';
    tip.textContent = message;
    body.prepend(tip);
    setTimeout(() => tip.remove(), 3000);
  }

  // ---------- 技能管理面板 ----------
  // 复用插件面板的 DOM helper（pluginAction / pluginPanelMessage 都是纯展示、无状态）
  // 与 plugin-panel__* CSS，避免两套样式。配方全部用 textContent，绝不拼 innerHTML。

  /** ⋮ →「🧠 技能」：两个标签共用同一个 dialog，默认「我的技能」 */
  private async showSkillPanel(): Promise<void> {
    this.toggleMenu(false);
    this.skillPanelFocus = undefined;
    // 每次打开都回到「全部」，不把上次筛选残留带进新会话（默认列表显示全部）
    this.skillCategoryFilter = CATEGORY_ALL;
    void this.dialog.show({
      type: 'custom',
      title: '技能管理',
      content:
        '<div class="plugin-panel" id="skillPanelRoot">'
        + '<div class="plugin-panel__tabs" id="skillPanelTabs">'
        + '<button type="button" class="plugin-panel__tab" data-tab="local">我的技能</button>'
        + '<button type="button" class="plugin-panel__tab" data-tab="online">在线技能</button>'
        + '</div>'
        + '<div class="plugin-panel__categories" id="skillPanelCategories"></div>'
        + '<div class="plugin-panel__body" id="skillPanelBody"></div>'
        + '</div>',
      buttons: [{ id: 'close', text: '关闭' }],
    });
    document.getElementById('skillPanelTabs')
      ?.querySelectorAll<HTMLButtonElement>('.plugin-panel__tab')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const tab = btn.dataset['tab'];
          if (tab === 'local' || tab === 'online') {
            this.skillPanelTab = tab;
            void this.refreshSkillPanel();
          }
        });
      });
    await this.refreshSkillPanel();
  }

  private async refreshSkillPanel(noStore = false): Promise<void> {
    const seq = ++this.skillPanelSeq;
    const root = document.getElementById('skillPanelRoot');
    const body = document.getElementById('skillPanelBody');
    const bar = document.getElementById('skillPanelCategories');
    if (!root || !body) return;
    if (bar) {
      this.buildCategoryBar(bar, [], this.skillCategoryFilter, (next) => {
        this.skillCategoryFilter = next;
        this.selectSkillCategory(next);
      });
    }
    root.querySelectorAll<HTMLButtonElement>('.plugin-panel__tab').forEach((btn) => {
      btn.classList.toggle('plugin-panel__tab--active', btn.dataset['tab'] === this.skillPanelTab);
    });
    if (this.skillPanelTab === 'online') {
      await this.refreshSkillOnlinePanel(body, seq, noStore);
      return;
    }
    body.replaceChildren();
    const catalog = this.skillCatalog;
    if (!catalog) {
      body.appendChild(this.pluginPanelMessage('技能系统未就绪。'));
      this.applySkillFlash(body);
      return;
    }
    let entries: UserSkillEntry[];
    try {
      entries = await catalog.userStore().list();
    } catch (error) {
      if (seq !== this.skillPanelSeq || !root.isConnected) return;
      body.appendChild(this.pluginPanelMessage(
        `读取本地技能失败：${error instanceof Error ? error.message : String(error)}`,
      ));
      this.applySkillFlash(body);
      return;
    }
    if (seq !== this.skillPanelSeq || !root.isConnected) return;
    if (document.getElementById('skillPanelBody') !== body) return;
    if (entries.length === 0) {
      body.appendChild(this.pluginPanelMessage(
        '本地还没有技能。切到「在线技能」标签安装官方配方，或用「🧠 技能开发」角色让智能体自建。',
      ));
      this.applySkillFlash(body);
      return;
    }
    const present: ExtensionCategory[] = [];
    for (const entry of entries) {
      const card = this.buildUserSkillCard(entry, catalog);
      const category = skillCategory(entry.recipe.id, entry.recipe.category);
      card.dataset['category'] = category;
      card.dataset['panelKey'] = `local:${entry.recipe.id}`;
      present.push(category);
      body.appendChild(card);
    }
    if (bar) {
      this.buildCategoryBar(bar, present, this.skillCategoryFilter, (next) => {
        this.skillCategoryFilter = next;
        this.selectSkillCategory(next);
      });
    }
    this.applyCategoryFilter(body, this.skillCategoryFilter);
    this.applySkillFlash(body);
  }

  /** 在线技能标签：当前源 + 逐条安装状态；browse 走网络，用 seq 防竞态 */
  private async refreshSkillOnlinePanel(body: HTMLElement, seq: number, noStore: boolean): Promise<void> {
    body.replaceChildren();
    const catalog = this.skillCatalog;
    if (!catalog) {
      body.appendChild(this.pluginPanelMessage('技能系统未就绪。'));
      this.applySkillFlash(body);
      return;
    }
    body.appendChild(this.pluginPanelMessage('正在读取技能源…'));
    let result: SkillCatalogBrowseResult;
    try {
      result = await catalog.browse(noStore);
    } catch (error) {
      if (seq !== this.skillPanelSeq || !body.isConnected) return;
      body.replaceChildren();
      body.appendChild(this.pluginPanelMessage(
        `读取技能源失败：${error instanceof Error ? error.message : String(error)}`,
      ));
      this.applySkillFlash(body);
      return;
    }
    if (seq !== this.skillPanelSeq || !body.isConnected) return;
    if (document.getElementById('skillPanelBody') !== body) return;

    body.replaceChildren();
    if (result.error !== undefined) {
      const tip = this.pluginPanelMessage(`源不可达：${result.error}`);
      tip.style.color = '#c23b3b';
      body.appendChild(tip);
    }
    body.appendChild(this.buildSkillSourceManager(catalog, result.source));
    if (result.items.length === 0) {
      body.appendChild(this.pluginPanelMessage(
        result.error !== undefined ? '暂时没有可显示的配方。' : '当前源里没有技能配方。',
      ));
    } else {
      const present: ExtensionCategory[] = [];
      for (const item of result.items) {
        const card = this.buildOnlineSkillCard(item, result.source, catalog);
        const category = skillCategory(item.recipe.id, item.recipe.category);
        card.dataset['category'] = category;
        card.dataset['panelKey'] = `online:${item.recipe.id}`;
        present.push(category);
        body.appendChild(card);
      }
      const bar = document.getElementById('skillPanelCategories');
      if (bar) {
        this.buildCategoryBar(bar, present, this.skillCategoryFilter, (next) => {
          this.skillCategoryFilter = next;
          this.selectSkillCategory(next);
        });
      }
      this.applyCategoryFilter(body, this.skillCategoryFilter);
    }
    this.applySkillFlash(body);
    if (noStore) {
      body.prepend(this.pluginPanelMessage('已重新读取在线源（忽略浏览器缓存）'));
    }
  }

  /** 当前技能源面板：默认只显示一行，点「修改」展开配置（单源，可恢复官方默认） */
  private buildSkillSourceManager(catalog: SkillCatalogService, source: SkillSource): HTMLElement {
    const box = document.createElement('div');
    box.className = 'plugin-panel__sources';
    const head = document.createElement('div');
    head.className = 'plugin-panel__sources-head';
    const info = document.createElement('span');
    info.className = 'plugin-panel__source-current';
    info.textContent = source.official ? `官方 · ${source.url}` : source.url;
    const editBtn = this.pluginAction('修改', () => {
      config.hidden = !config.hidden;
      editBtn.textContent = config.hidden ? '修改' : '收起';
      if (!config.hidden) input.focus();
    }, 'plugin-panel__primary');
    // 手动刷新放在「修改」右侧，与插件源面板一致。
    const refreshBtn = this.pluginAction('刷新', () => {
      void this.refreshSkillPanel(true);
    });
    refreshBtn.title = '忽略浏览器缓存，重新读取在线源';
    head.append(info, editBtn, refreshBtn);
    box.appendChild(head);

    const config = document.createElement('div');
    config.className = 'plugin-panel__source-config';
    config.hidden = true;
    const row = document.createElement('div');
    row.className = 'plugin-panel__source-add';
    const input = document.createElement('input');
    input.type = 'url';
    input.value = source.url;
    input.className = 'plugin-panel__source-input';
    const saveBtn = this.pluginAction('保存', () => {
      const raw = input.value.trim();
      if (!raw) return;
      void (async () => {
        try {
          await catalog.setSource(raw);
          this.skillPanelFlash = { text: '技能源已更新', error: false };
          await this.refreshSkillPanel();
        } catch (error) {
          this.showSkillError(`保存失败：${error instanceof Error ? error.message : String(error)}`);
        }
      })();
    }, 'plugin-panel__primary');
    row.append(input, saveBtn);
    config.appendChild(row);
    if (!source.official) {
      config.appendChild(this.pluginAction('恢复官方默认源', () => {
        void (async () => {
          try {
            await catalog.resetSource();
            this.skillPanelFlash = { text: '已恢复官方默认源', error: false };
            await this.refreshSkillPanel();
          } catch (error) {
            this.showSkillError(`恢复失败：${error instanceof Error ? error.message : String(error)}`);
          }
        })();
      }));
    }
    const hint = document.createElement('div');
    hint.className = 'plugin-panel__sources-hint';
    hint.textContent = '自定义源内容未经官方审核；技能配方只声明宿主已有的原语，绝不执行远程代码。';
    config.appendChild(hint);
    box.appendChild(config);
    return box;
  }

  /** 配方卡片共用部分：名称 / 状态 / 元信息 / 触发词 / 原语 / 摘要 */
  private buildSkillCardHead(recipe: SkillRecipe, state: { text: string; on: boolean }): HTMLElement {
    const card = document.createElement('div');
    const category = skillCategory(recipe.id, recipe.category);
    card.dataset['category'] = category;
    card.className = 'plugin-panel__card';
    const head = document.createElement('div');
    head.className = 'plugin-panel__head';
    const name = document.createElement('span');
    name.className = 'plugin-panel__name';
    name.textContent = recipe.name;
    const badge = document.createElement('span');
    badge.className = `plugin-panel__state${state.on ? ' plugin-panel__state--on' : ''}`;
    badge.textContent = state.text;
    head.append(name, badge);
    this.appendCategoryBadge(head, category);
    card.appendChild(head);

    const meta = document.createElement('div');
    meta.className = 'plugin-panel__meta';
    meta.textContent = `${recipe.id} · v${recipe.version} · 原语：${recipe.primitives.join('、')}`;
    card.appendChild(meta);
    const intent = document.createElement('div');
    intent.className = 'plugin-panel__intent';
    intent.textContent = recipe.summary;
    card.appendChild(intent);
    return card;
  }

  /** 本地技能卡片（自建 + 已安装）：查看配方 / 启停 / 删除（内联二次确认） */
  private buildUserSkillCard(entry: UserSkillEntry, catalog: SkillCatalogService): HTMLElement {
    const recipe = entry.recipe;
    const unknown = recipe.primitives.filter((n) => !this.skillPrimitives?.has(n));
    const origin = entry.source === 'online' ? '在线安装' : '自建';
    const state = unknown.length > 0
      ? { text: `不可用（缺原语 ${unknown.join('、')}）`, on: false }
      : { text: `${origin} · ${entry.enabled ? '已启用' : '停用'}`, on: entry.enabled };
    const card = this.buildSkillCardHead(recipe, state);
    const actions = document.createElement('div');
    actions.className = 'plugin-panel__actions';

    const viewBtn = this.pluginAction('查看', () => {
      const existing = card.querySelector('.plugin-panel__code');
      if (existing) {
        existing.remove();
        viewBtn.textContent = '查看';
        return;
      }
      const pre = document.createElement('pre');
      pre.className = 'plugin-panel__code';
      pre.textContent = JSON.stringify(recipe, null, 2);
      card.appendChild(pre);
      viewBtn.textContent = '收起';
    });
    actions.appendChild(viewBtn);
    const copyBtn = this.pluginAction('复制', () =>
      void this.copyPluginText(JSON.stringify(recipe, null, 2), copyBtn));
    actions.appendChild(copyBtn);

    actions.appendChild(this.pluginAction(entry.enabled ? '停用' : '启用', () => {
      void (async () => {
        try {
          await catalog.userStore().setEnabled(recipe.id, !entry.enabled);
          // 刷新后定位回这个条目，别让用户从头找。
          this.skillPanelFocus = { key: `local:${recipe.id}` };
          await this.refreshSkillPanel();
        } catch (error) {
          this.showSkillError(`操作失败：${error instanceof Error ? error.message : String(error)}`);
        }
      })();
    }));

    // 在线安装技能的 id 由发布方维护，只读、不能改名；只给自建条目显示入口。
    if (entry.source !== 'online') {
      actions.appendChild(this.pluginAction('改 ID', () => {
        this.inlineRenameRow(
          actions, recipe.id,
          async (newId) => {
            await catalog.userStore().renameId(recipe.id, newId);
            this.skillPanelFocus = { key: `local:${newId}` };
            await this.refreshSkillPanel();
          },
          (message) => this.showSkillError(`改 ID 失败：${message}`),
          () => void this.refreshSkillPanel(),
        );
      }));
    }

    actions.appendChild(this.pluginAction('删除', () => {
      actions.replaceChildren();
      const tip = document.createElement('span');
      tip.textContent = '确认删除这条本地技能？';
      tip.style.cssText = 'color:#c23b3b;font-size:12px;align-self:center;';
      actions.appendChild(tip);
      actions.appendChild(this.pluginAction('确认删除', () => {
        void (async () => {
          try {
            await catalog.userStore().remove(recipe.id);
            this.skillPanelFlash = { text: '已删除本地技能', error: false };
            await this.refreshSkillPanel();
          } catch (error) {
            this.showSkillError(`删除失败：${error instanceof Error ? error.message : String(error)}`);
          }
        })();
      }, 'plugin-panel__danger'));
      actions.appendChild(this.pluginAction('取消', () => void this.refreshSkillPanel()));
    }, 'plugin-panel__danger'));

    card.appendChild(actions);
    return card;
  }

  /**
   * 在线源里的配方：状态来自 browse()（已装 / 有更新 / 未安装 / 缺原语不可用）。
   * 安装 / 更新写进本地库后切到「我的技能」并定位该条目再刷新面板。
   */
  private buildOnlineSkillCard(
    item: SkillBrowseItem, source: SkillSource, catalog: SkillCatalogService,
  ): HTMLElement {
    const recipe = item.recipe;
    const origin = source.official ? '官方源' : '自定义源';
    const stateText: Record<SkillBrowseItem['state'], string> = {
      new: `未安装 · ${origin}`,
      installed: `已安装 · ${origin}`,
      update: `有更新 · ${origin}`,
      unavailable: item.reason ?? '不可用',
    };
    const state = {
      text: stateText[item.state],
      on: item.state === 'installed' || item.state === 'update',
    };
    const card = this.buildSkillCardHead(recipe, state);
    const actions = document.createElement('div');
    actions.className = 'plugin-panel__actions';
    const viewBtn = this.pluginAction('查看', () => {
      const existing = card.querySelector('.plugin-panel__code');
      if (existing) {
        existing.remove();
        viewBtn.textContent = '查看';
        return;
      }
      const pre = document.createElement('pre');
      pre.className = 'plugin-panel__code';
      pre.textContent = JSON.stringify(recipe, null, 2);
      card.appendChild(pre);
      viewBtn.textContent = '收起';
    });
    actions.appendChild(viewBtn);
    const copyBtn = this.pluginAction('复制', () =>
      void this.copyPluginText(JSON.stringify(recipe, null, 2), copyBtn));
    actions.appendChild(copyBtn);
    if (item.state === 'new' || item.state === 'update') {
      actions.appendChild(this.pluginAction(item.state === 'update' ? '更新' : '安装', () => {
        void (async () => {
          // 依赖插件闸门：先只读推导本次要顺带装 / 启用的插件，再弹框让用户拍板。
          // 无插件依赖（散文配方 / 依赖都已满足）→ actions 为空，直接装技能且不弹框。
          const gate = await this.confirmSkillPluginInstall(recipe);
          if (!gate.proceed) {
            // 放弃 / blockers / 依赖处理失败：本次不装技能，也不装 / 启用任何插件。
            // 面板仍刷新一次，好让 flash / 已装插件状态如实呈现。
            await this.refreshSkillPanel();
            return;
          }
          const out = await catalog.install(recipe);
          // 依赖插件处理回执与技能安装回执合并成一条 flash，别让后者盖掉前者。
          const prefix = gate.note !== undefined ? `${gate.note} ` : '';
          this.skillPanelFlash = { text: `${prefix}${out.message}`, error: !out.ok };
          if (out.ok) {
            // 安装 / 更新后仍停留在「在线技能」列表，并定位到刚操作的条目：
            // 刷新后按钮状态会变为「已安装」，用户能直接看到操作结果。
            // 若当前分类筛选会隐藏该条目，聚焦时切到它所属分类。
            this.skillPanelFocus = {
              key: `online:${recipe.id}`,
              revealCategory: skillCategory(recipe.id, recipe.category),
            };
          }
          await this.refreshSkillPanel();
        })();
      }, 'plugin-panel__primary'));
    } else if (item.state === 'installed') {
      const done = this.pluginAction('已安装', () => { /* 本地已有，无需再装 */ });
      done.disabled = true;
      actions.appendChild(done);
    }
    // unavailable：只展示原因，不给安装按钮
    card.appendChild(actions);
    return card;
  }

  private applySkillFlash(body: HTMLElement): void {
    const flash = this.skillPanelFlash;
    this.skillPanelFlash = undefined;
    if (flash !== undefined) {
      const tip = this.pluginPanelMessage(flash.text);
      if (flash.error) tip.style.color = '#c23b3b';
      body.prepend(tip);
    }
    const focus = this.skillPanelFocus;
    this.skillPanelFocus = undefined;
    if (focus !== undefined) this.applyPanelFocus(body, focus);
  }

  private showSkillError(message: string): void {
    const body = document.getElementById('skillPanelBody')
      ?? document.getElementById('skillPanelRoot');
    if (!body) return;
    const tip = document.createElement('div');
    tip.className = 'plugin-panel__empty';
    tip.style.color = '#c23b3b';
    tip.textContent = message;
    body.prepend(tip);
    setTimeout(() => tip.remove(), 3000);
  }

  /**
   * 技能安装前的依赖插件闸门。proceed=true 才允许继续调用 catalog.install(recipe)；
   * note 是插件处理回执，由调用方合并进技能面板 flash（别让后者盖掉前者）。
   *
   * - plan() 只读推导：无插件依赖 / 依赖都已启用 → 零动作，直接返回 true（不弹框）；
   * - blockers（插件系统未装配 / 在线源找不到 / 条目不可装）→ 中文 flash + false，放弃装技能；
   * - 有动作 → 独立 overlay 弹框列出将顺带安装 / 启用的插件；取消 / 关闭 / 遮罩 / Esc
   *   一律放弃整次技能安装（插件一律不动）；确认才 apply() 安装 + 启用；
   * - apply() 失败（含部分成功）→ 中文 flash + false，不装技能，避免留下跑不起来的残废配方；
   * - 成功后 refreshOperatorRegistry() 重建算子表快照：新启用的插件算子本轮即可被
   *   workflow runner 命中。插件面板若正开着也顺手刷新一次（状态不漂移）。
   *
   * 弹框不走单例 WebDialog：技能面板已占着它，嵌套 show 会覆盖 resolvePromise。
   * 与 SecretPromptDialog 同款自建 overlay，动态文本一律 textContent。
   */
  private async confirmSkillPluginInstall(
    recipe: SkillRecipe,
  ): Promise<{ proceed: boolean; note?: string }> {
    const abort = { proceed: false };
    const proceed = { proceed: true };
    const installer = this.skillPluginInstaller;
    if (installer === undefined) {
      // 装配失败只在「确实有依赖」时拦一下；散文技能零回归。
      const deps = skillPluginResourceIds(recipe);
      if (deps.length > 0) {
        this.skillPanelFlash = {
          text: `插件系统未就绪，技能依赖 ${deps.join('、')}，已放弃安装。`, error: true,
        };
        return abort;
      }
      return proceed;
    }

    let plan: SkillPluginPlan;
    try {
      plan = await installer.plan(recipe);
    } catch (error) {
      this.skillPanelFlash = {
        text: `检查依赖插件失败：${error instanceof Error ? error.message : String(error)}，已放弃安装技能。`,
        error: true,
      };
      return abort;
    }
    if (plan.blockers.length > 0) {
      this.skillPanelFlash = {
        text: `依赖插件无法自动安装：${plan.blockers.join('；')}。已放弃安装技能。`, error: true,
      };
      return abort;
    }
    // 无插件依赖 / 依赖都已启用：不弹框，保持原有「一键安装即刻生效」。
    if (plan.actions.length === 0) return proceed;

    const confirmed = await this.openSkillPluginConfirmDialog(recipe.name, plan.actions);
    if (!confirmed) {
      this.skillPanelFlash = { text: '已放弃安装技能，未安装 / 启用任何插件。', error: false };
      return abort;
    }

    let out: Awaited<ReturnType<SkillPluginInstaller['apply']>>;
    try {
      out = await installer.apply(plan);
    } catch (error) {
      this.skillPanelFlash = {
        text: `安装依赖插件失败：${error instanceof Error ? error.message : String(error)}，已放弃安装技能。`,
        error: true,
      };
      return abort;
    }
    // 启用过工件，重建宿主算子表快照（启用失败的那几条本就不在 enabled 集合里）。
    if (out.enabled.length > 0) await this.refreshOperatorRegistry();
    if (!out.ok) {
      this.skillPanelFlash = { text: `${out.message} 已放弃安装技能。`, error: true };
      return abort;
    }
    // 成功：插件面板若正开着顺手刷新一次（状态不漂移），回执由调用方合并进 flash。
    if (document.getElementById('pluginPanelRoot') !== null) {
      await this.refreshPluginPanel();
    }
    return { proceed: true, note: out.message };
  }

  /**
   * 独立的「顺带安装启用插件」确认弹框（不用单例 WebDialog，避免与技能面板嵌套冲突）。
   * true = 用户明确同意；false = 放弃（取消 / 关闭 / 点遮罩 / Esc 四路等价）。
   * 动态文本全部 textContent，不拼 innerHTML；Promise 只结算一次。
   */
  private openSkillPluginConfirmDialog(
    skillName: string, actions: readonly SkillPluginAction[],
  ): Promise<boolean> {
    const OVERLAY_ID = 'skillPluginConfirmOverlay';
    document.getElementById(OVERLAY_ID)?.remove();
    const overlay = document.createElement('div');
    overlay.id = OVERLAY_ID;
    overlay.style.cssText =
      'position: fixed; inset: 0; z-index: 10000; display: flex;'
      + ' align-items: center; justify-content: center; background: rgba(20,18,40,.55);';
    const card = document.createElement('div');
    card.style.cssText =
      'width: min(480px, calc(100vw - 32px)); max-height: 90vh; overflow: auto;'
      + ' background: #fff; border-radius: 14px; box-shadow: 0 18px 60px rgba(0,0,0,.28);'
      + ' font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: #333;';
    overlay.appendChild(card);

    const head = document.createElement('div');
    head.style.cssText = 'padding: 18px 20px 10px; border-bottom: 1px solid #eee;';
    const title = document.createElement('h3');
    title.textContent = '安装技能前请确认';
    title.style.cssText = 'margin: 0 0 6px; font-size: 17px; color: #333;';
    head.appendChild(title);
    head.appendChild(this.confirmDialogText(
      `技能「${skillName}」依赖下列插件。确认后会自动安装 / 启用它们，再安装技能。`,
      'margin: 0; font-size: 13px; line-height: 1.6; color: #555;',
    ));
    card.appendChild(head);

    const body = document.createElement('div');
    body.style.cssText = 'padding: 14px 20px;';
    const list = document.createElement('ul');
    list.style.cssText = 'margin: 0; padding-left: 20px; font-size: 13px; line-height: 1.9; color: #333;';
    const kindText: Readonly<Record<SkillPluginAction['kind'], string>> = {
      install: '安装并启用',
      update: '更新并启用',
      enable: '启用（已安装、当前停用）',
    };
    for (const action of actions) {
      const li = document.createElement('li');
      li.textContent = `${action.name}（${action.resourceId}）：${kindText[action.kind]}`;
      list.appendChild(li);
    }
    body.appendChild(list);
    body.appendChild(this.confirmDialogText(
      '插件源码来自当前在线插件源，安装前照旧做兼容性检查与 QuickJS 沙箱试跑；'
      + '启用只针对上面这些依赖插件，不影响其它插件。',
      'margin: 12px 0 0; font-size: 11px; line-height: 1.6; color: #888;',
    ));
    body.appendChild(this.confirmDialogText(
      '点「放弃安装技能」或关闭本框，则本次不安装技能，也不安装 / 启用任何插件。',
      'margin: 6px 0 0; font-size: 11px; line-height: 1.6; color: #8a6d00;',
    ));
    card.appendChild(body);

    const foot = document.createElement('div');
    foot.style.cssText =
      'display: flex; justify-content: flex-end; gap: 10px; padding: 12px 20px 18px;'
      + ' border-top: 1px solid #eee; flex-wrap: wrap;';
    card.appendChild(foot);
    document.body.appendChild(overlay);

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (value: boolean): void => {
        if (settled) return;
        settled = true;
        overlay.remove();
        document.removeEventListener('keydown', onKey);
        resolve(value);
      };
      const onKey = (e: KeyboardEvent): void => {
        if (e.key === 'Escape') finish(false);
      };
      document.addEventListener('keydown', onKey);
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) finish(false);
      });
      const cancel = this.pluginAction('放弃安装技能', () => finish(false));
      cancel.style.cssText =
        'padding: 8px 16px; border: 1px solid #ddd; border-radius: 8px;'
        + ' background: #fff; color: #666; font-size: 13px; cursor: pointer;';
      foot.appendChild(cancel);
      const confirm = this.pluginAction('确认安装（技能 + 依赖插件）', () => finish(true),
        'plugin-panel__primary');
      confirm.style.cssText =
        'padding: 8px 18px; border: 0; border-radius: 8px; background: #5b4b9e;'
        + ' color: #fff; font-size: 13px; font-weight: 600; cursor: pointer;';
      foot.appendChild(confirm);
      confirm.focus();
    });
  }

  /** 确认弹框里的纯文本段落（textContent 防注入） */
  private confirmDialogText(text: string, css: string): HTMLParagraphElement {
    const el = document.createElement('p');
    el.textContent = text;
    el.style.cssText = css;
    return el;
  }

  // ---------- 工具 ----------

  private formatTime(ts: number): string {
    const d = new Date(ts);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  private escapeHtml(raw: string): string {
    return raw
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
}
