/**
 * AI 助手用例实现
 * @module application/assistant/AssistantUseCase
 */
import type { IAssistantUseCase, IntentRecognizeResult } from './IAssistantUseCase';
import type { IMessageRenderer } from './IMessageRenderer';
import type { IJumpDecision, AlternativeIntent } from './IJumpDecision';
import type { IEntityExtractor } from '../../domain/intent/IEntityExtractor';
import type { ISessionService } from '../../services/session/ISessionService';
import type { IManagementService } from '../../services/management/IManagementService';
import type { StorageBrowserService } from '../../services/storage/StorageBrowserService';
import type { PerformanceBrowserService } from '../../services/performance/PerformanceBrowserService';
import type { IExportService } from '../../services/export';
import type { IDialog } from '../../presentation/core/interfaces/IDialog';
import { IntentRecognizer } from '../../domain/intent';
import { INTENT_CONFIG } from '../../domain/intent/intent-config';
import { ChatHistoryManager } from './ChatHistoryManager';
import { CommandHandler } from './CommandHandler';
import { DEFAULT_REMOTE_BASE } from '../../infrastructure/network/core/ServerConfig';
import { buildArchiveUrl } from '../../domain/sgf/SGFUtils';
import { checkRequiredParamsForBackground } from '../../domain/intent/BackgroundTaskChecker';
import { buildLLMStatusText, isLLMCommand, redactCommand } from './LLMCommand';
import { AssistantMessageService } from './AssistantMessageService';
import { AssistantTaskService } from './AssistantTaskService';
/**
 * AI 助手用例配置
 */
export interface AssistantUseCaseConfig {
  messageRenderer: IMessageRenderer;
  jumpDecision: IJumpDecision;
  entityExtractor: IEntityExtractor;
  chatHistoryManager: ChatHistoryManager;
  sessionService?: ISessionService; // SessionService(可选)
  managementService: IManagementService; // 管理服务
  /** 远程资源服务器基础 URL，默认 https://bot.weiqi.lol */
  remoteBase?: string;
  exportService?: IExportService; // 导出服务(可选)
  storageService?: any; // 存储服务(可选)
  storageBrowserService?: StorageBrowserService; // 存储浏览服务(可选)
  performanceBrowserService?: PerformanceBrowserService; // 性能浏览服务(可选)
  dialog?: IDialog; // 对话框(可选)
  openLLMConfigureDialog?: () => void;
}
/**
 * AI 助手用例
 * 协调意图识别、实体提取、跳转决策等模块
 */
export class AssistantUseCase implements IAssistantUseCase {

  private messageRenderer: IMessageRenderer;
  private jumpDecision: IJumpDecision;
  private entityExtractor: IEntityExtractor;
  private chatHistoryManager: ChatHistoryManager;
  private sessionService: ISessionService | undefined; // SessionService 实例(可选)
  private exportService: IExportService | undefined; // 导出服务(可选)
  private intentRecognizer: IntentRecognizer;
  private commandHandler: CommandHandler;
  private messageService: AssistantMessageService;
  private taskService: AssistantTaskService;

  constructor(config: AssistantUseCaseConfig) {
    this.messageRenderer = config.messageRenderer;
    this.jumpDecision = config.jumpDecision;
    this.entityExtractor = config.entityExtractor;
    this.chatHistoryManager = config.chatHistoryManager;
    this.messageService = new AssistantMessageService(config.messageRenderer, config.chatHistoryManager);
    this.taskService = new AssistantTaskService(this.messageService, config.jumpDecision, config.chatHistoryManager);
    this.sessionService = config.sessionService; // 接收 SessionService
    this.exportService = config.exportService; // 接收导出服务
    this.intentRecognizer = new IntentRecognizer();
    this.commandHandler = new CommandHandler({
      messageRenderer: config.messageRenderer,
      chatHistoryManager: config.chatHistoryManager,
      managementService: config.managementService,
      remoteBase: config.remoteBase ?? DEFAULT_REMOTE_BASE,
      storageService: config.storageService,
      storageBrowserService: config.storageBrowserService,
      performanceBrowserService: config.performanceBrowserService,
      dialog: config.dialog,
      openLLMConfigureDialog: config.openLLMConfigureDialog,
    });
  }

  /**
   * 设置 ChatHistoryManager(用于延迟初始化)
   */
  setChatHistoryManager(chatHistoryManager: ChatHistoryManager): void {
    this.chatHistoryManager = chatHistoryManager;
    this.messageService.setChatHistoryManager(chatHistoryManager);
    this.taskService.setChatHistoryManager(chatHistoryManager);
    // 同时更新 CommandHandler 的 chatHistoryManager
    (this.commandHandler as any).chatHistoryManager = chatHistoryManager;
  }
  /**
   * 初始化
   */
  async init(): Promise<void> {
    // 不再需要 showCompletedTasks,因为任务结果已经通过 updateMessageByTaskId 更新到消息历史中
  }

  /**
   * 查询并显示已完成的任务
   */
  private async showCompletedTasks(): Promise<void> {
    try {
      // 检查是否在 App 环境中
      if (typeof window === 'undefined' || !window.TaskBridge) {
        console.log('Not in App environment or TaskBridge not available');
        return;
      }

      // 获取已完成的任务列表
      const completedTasks = await window.TaskBridge.getCompletedTasks();

      if (!completedTasks || completedTasks.length === 0) {
        console.log('No completed tasks');
        return;
      }

      console.log(`Found ${completedTasks.length} completed tasks`);

      // 按时间排序(已在后端排序,这里只是确保)
      completedTasks.sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0));

      // 显示每个任务的结果
      for (const task of completedTasks) {
        await this.showTaskResult(task);

        // 删除已显示的任务
        try {
          await window.TaskBridge.deleteTask(task.id);
          console.log(`Deleted task: ${task.id}`);
        } catch (error) {
          console.error(`Failed to delete task ${task.id}:`, error);
        }
      }
    } catch (error) {
      console.error('Failed to show completed tasks:', error);
    }
  }

  /**
   * 显示单个任务的结果
   */
  private async showTaskResult(task: any): Promise<void> {
    // 构造回复消息
    let responseText = `✅ ${task.title || '任务完成'}\n\n${task.message || '任务已成功完成'}`;

    // 如果有详情链接,添加导航链接
    if (task.detailUrl) {
      // 构造完整的 URL
      const fullUrl = task.detailUrl.startsWith('http')
        ? task.detailUrl
        : `http://localhost:8088${task.detailUrl}`;

      responseText += `\n\n[查看详情](${fullUrl})`;
    }

    // 显示回复
    await this.messageService.renderAndStoreMessage(responseText, false);
  }

  /**
   * 直接展示当前 LLM 配置（脱敏），不经过 sendMessage。
   * 供配置弹层保存成功后刷新状态使用：不渲染用户消息、不触发命令分发。
   */
  async showLLMStatus(): Promise<void> {
    const text = buildLLMStatusText();
    await this.messageService.renderAndStoreMessage(text ?? 'ℹ️ 尚未配置 LLM。使用 `/llm configure` 接入。', false);
  }

  /**
   * 发送消息
   */
  async sendMessage(text: string): Promise<void> {
    if (!text || !text.trim()) {
      return;
    }

    // ⚠️ /llm 旧式参数可能包含 API Key：必须在通用「渲染+存历史」之前脱敏，
    // 防止用户仍按旧用法输入时，明文进入 IndexedDB 或 exportHistory。
    const isLlmCfg = isLLMCommand(text);
    const displayText = isLlmCfg ? redactCommand(text) : text;

    // 添加用户消息(命令和普通消息都需要保存)
    await this.messageService.renderAndStoreMessage(displayText, true);

    // 检查是否是命令(以 "/" 开头)。命令永远本地处理，不走 LLM。
    if (text.trim().startsWith('/')) {
      // /llm 需要原始文本（apiKey 大小写敏感），其余命令保持原样
      await this.commandHandler.handleCommand(isLlmCfg ? text : displayText);
      return;
    }

    // 显示打字状态
    this.messageRenderer.showTyping();

    // 预测意图：一律走本地意图识别流程，不经过 LLM。
    // LLM 配置仍可由独立 AI 对话页使用；功能助手页即使配置了 LLM，
    // 意图识别也保持与未接入 LLM 时完全一致（IntentRecognizer.recognize）。
    const recognizeResult = this.predictIntent(text);

    const intent = recognizeResult.intent;
    const params = recognizeResult.params;
    const alternatives = recognizeResult.alternatives;
    const responseType = recognizeResult.responseType || 'foreground';

    // 提取实体(合并结果)
    const entities = { ...this.entityExtractor.extract(text, intent), ...params };

    // 保存原始文本(用于周期性任务解析时间表达式)
    entities['text'] = text;

    // 泛化词候选：显示精确关键词供用户选择
    this.messageRenderer.hideTyping();
    if (params['candidates']) {
      const linksHtml = (params['candidates'] as string[])
        .map((kw, i) => `<a href="#" onclick="quickSend('${kw}'); return false;" class="intent-option-link" data-keyword="${kw}" style="display: inline-block; margin: 8px 12px 8px 0; color: #667eea; text-decoration: none; font-size: 15px; font-weight: 500;">${i + 1}. ${kw}</a>`)
        .join('');
      const responseText = `我识别到多个可能的意图,请选择:

${linksHtml}`;
      await this.messageService.renderAndStoreMessage(responseText, false);
      console.info('泛化词候选已显示:', params['candidates']);
      return;
    }
    // 处理查询任务进度
    if (intent === 'query_task_progress') {
      await this.handleQueryTaskProgress(entities);
      return;
    }

    // 处理取消任务
    if (intent === 'cancel_task') {
      await this.handleCancelTask(entities);
      return;
    }

    // 隐藏打字状态
    this.messageRenderer.hideTyping();
    // 如果检测到 SGF 内容,通过 SessionService 传递避免 URL 过长
    if (entities['sgf']) {
      if (this.sessionService) {
        // 通过 SessionService 传递 SGF，URL 只传 sessionId（约30字符）
        const sessionId = await this.sessionService.create('fetcher', { sgf: entities['sgf'] });
        delete entities['sgf'];
        entities['sessionId'] = sessionId;
        console.info('[AssistantUseCase] 已通过 SessionService 传递 SGF, sessionId:', sessionId);
      } else {
        // fallback：无 SessionService 时仍用 archive URL（兼容旧环境）
        const archiveUrl = buildArchiveUrl(entities['sgf']);
        entities['url'] = archiveUrl;
        delete entities['sgf'];
        console.warn('[AssistantUseCase] SessionService 不可用，SGF 通过 archive URL 传递，可能超长');
      }
    }
    // 判断是否精确匹配（输入完全等于核心关键词或变体关键词）
    const isExactMatch = !!(recognizeResult.matchedKeywords && recognizeResult.matchedKeywords.length > 0);
    
    // 获取跳转决策
    const decision = this.jumpDecision.getJumpDecision(
      intent,
      recognizeResult.confidence,
      entities,
      alternatives,
      isExactMatch
    );
    // 检查是否显示候选意图
    if (decision.showAlternatives && alternatives && alternatives.length > 0) {
      await this.handleAlternatives(intent, entities, alternatives);
      return;
    }
    // 获取意图配置
    const config = INTENT_CONFIG[intent];
    if (config) {
      // 检测是否在 App 环境中
      const isApp = this.isAppEnvironment();

      // 检测是否支持后台任务
      const supportsBackground = this.supportsBackgroundTask(intent);

      // 检查是否满足后台任务的必要参数
      const hasRequiredParams = checkRequiredParamsForBackground(intent, entities);

      // 最终判断:是否可以后台执行
      const canBackground = supportsBackground && hasRequiredParams;

      // 根据响应类型和环境决定执行方式
      // 优先级:周期性 > 用户明确后台 > 用户明确前台 > App环境默认后台 > 前台

      // 检查是否是用户明确要求前台执行(通过关键词判断)
      const FOREGROUND_KEYWORDS = ['打开', '查看', '看看', '显示', '进入', '手动'];
      const hasForegroundKeyword = FOREGROUND_KEYWORDS.some(kw => text.includes(kw));

      console.log('[AssistantUseCase] 任务执行判断:', {
        intent,
        responseType,
        isApp,
        supportsBackground,
        hasRequiredParams,
        canBackground,
        hasForegroundKeyword,
        entities: { archiveId: entities['archiveId'], player: entities['player'] }
      });

      if (responseType === 'periodic') {
        // 周期性任务
        await this.taskService.handlePeriodicTask(intent, entities, config);
      } else if (responseType === 'background') {
        // 用户明确要求后台执行
        await this.taskService.handleBackgroundTask(intent, entities, config);
      } else if (hasForegroundKeyword) {
        // 用户明确要求前台执行(有"打开"、"查看"等关键词),尊重用户选择
        await this.handleIntent(intent, entities, config, decision);
      } else if (isApp && canBackground) {
        // App环境+支持后台+满足必要参数 → 默认后台执行
        console.log('[AssistantUseCase] 执行后台任务');
        await this.taskService.handleBackgroundTask(intent, entities, config);
      } else {
        // 其他情况:前台执行
        console.log('[AssistantUseCase] 执行前台任务');
        await this.handleIntent(intent, entities, config, decision);
      }
    } else if (intent === 'help') {
      await this.handleHelp();
    } else {
      // 未接入 LLM 时本地识别器没有 chat 类型，无法判断的闲聊会落到 unknown。
      // 统一改为功能引导，和已接入 LLM 时的 chat 分支行为一致。
      await this.handleHelp();
    }
  }

  /**
   * 检测是否在 App 环境中
   */
  private isAppEnvironment(): boolean {
    return typeof navigator !== 'undefined' && navigator.userAgent.includes('WeiqiApp');
  }

  /**
   * 检测是否支持后台任务
   */
  private supportsBackgroundTask(intent: string): boolean {
    // 支持后台任务的意图列表
    const backgroundSupportedIntents = [
      'query_player',
      'analyze_opponent',
      'discover_joseki',  // 定式发现
      'generate_decision',  // 实战选点
      'download_game',  // 抓取棋谱
    ];
    return backgroundSupportedIntents.includes(intent);
  }

    /**
   * 预测意图
   */
  private predictIntent(text: string): IntentRecognizeResult {
    return this.intentRecognizer.recognize(text);
  }
  /**
   * 处理候选意图
   */
  private async handleAlternatives(
    intent: string,
    entities: Record<string, any>,
    alternatives: AlternativeIntent[]
  ): Promise<void> {
    const alternativeIntents = alternatives.map(alt => alt.intent);
    const allIntents = [intent, ...alternativeIntents];
    // 检查是否有 SGF 参数,如果有则通过 SessionService 传递
    const processedEntities = { ...entities };
    if (entities['sgf'] && this.sessionService) {
      const sessionId = await this.sessionService.create('replay', { sgf: entities['sgf'] });
      delete processedEntities['sgf'];
      processedEntities['sessionId'] = sessionId;
      console.info('已通过 SessionService 传递 SGF,sessionId:', sessionId);
    }
    // 构建候选链接 HTML
    const linksHtml = allIntents.map((int, idx) => {
      const cfg = INTENT_CONFIG[int];
      const name = cfg?.name || int;
      // 只有当 cfg 存在时才构建跳转链接
      const jumpUrl = cfg ? this.jumpDecision.buildJumpUrl(int, processedEntities, cfg) : '#';
      return `<a href="${jumpUrl}" class="intent-option-link" data-intent="${int}" style="display: inline-block; margin: 8px 12px 8px 0; color: #667eea; text-decoration: none; font-size: 15px; font-weight: 500;">${idx + 1}. ${name}</a>`;
    }).join('');
    const responseText = `我识别到多个可能的意图,请选择:\n\n${linksHtml}`;
    // 添加消息并展示候选链接
    await this.messageService.renderAndStoreMessage(responseText, false, { intent, entities });
    console.info('检测到候选意图,已显示链接:', allIntents);
  }
  /**
   * 处理已知意图
   */
  private async handleIntent(
    intent: string,
    entities: Record<string, any>,
    config: any,
    decision: { shouldJump: boolean; countdown: number; showAlternatives: boolean }
  ): Promise<void> {
    // 检查是否有 SGF 参数,如果有则通过 SessionService 传递
    const processedEntities = { ...entities };
    if (entities['sgf'] && this.sessionService) {
      const sessionId = await this.sessionService.create('replay', { sgf: entities['sgf'] });
      // 移除 sgf 参数,添加 sessionId
      delete processedEntities['sgf'];
      processedEntities['sessionId'] = sessionId;
      console.info('已通过 SessionService 传递 SGF,sessionId:', sessionId);
    }

    // 获取响应类型(从 decision 或 detectResponseType 获取)
    // 这里暂时不实现,等待 IntentRecognizer 传递 responseType
    // const responseType = decision.responseType || 'foreground';

    // 暂时使用原有逻辑
    // 构建跳转 URL
    const jumpUrl = this.jumpDecision.buildJumpUrl(intent, processedEntities, config);
    // 根据是否自动跳转决定文案
    const actionText = decision.shouldJump
      ? `自动执行 → ${config.name}`
      : `前往 ${config.name}`;
    // 构建回复
    let responseText = `好的!我将为您打开${config.name}`;
    if (Object.keys(entities).length > 0) {
      // 过滤掉URL类型的值,并缩短过长的值
      const displayValues = Object.entries(entities)
        .filter(([key, value]) => {
          // 过滤掉URL（在线链接 + 内置棋谱库 lib:// 链接）
          if (typeof value === 'string' && (value.startsWith('http://') || value.startsWith('https://') || value.startsWith('lib://'))) {
            return false;
          }
          // 过滤掉 text 参数（用于周期性任务，不需要显示）
          if (key === 'text') {
            return false;
          }
          return true;
        })
        .map(([key, value]) => {
          // 缩短过长的值
          if (typeof value === 'string' && value.length > 20) {
            return value.substring(0, 15) + '...';
          }
          return value;
        })
        .filter(v => v);
      if (displayValues.length > 0) {
        responseText += `(${displayValues.join('、')})`;
      }
    }
    responseText += '。';
    // 添加回复消息
    await this.messageService.renderAndStoreMessage(responseText, false, { intent, entities, actionUrl: jumpUrl, actionText });
    console.info('AI 消息已渲染和保存');
    // 根据跳转决策执行跳转
    if (decision.shouldJump && decision.countdown > 0) {
      this.messageRenderer.showCountdownJump(jumpUrl, decision.countdown, () => {
        console.info('用户取消了跳转');
      });
    }
  }
  /**
   * 处理帮助意图
   */
  private async handleHelp(): Promise<void> {
    const helpText = `我是围棋 AI 助手，可以帮您：

- 👤 **[查询棋手](../player/index.html)**
  - 查询业余棋手信息
  - 示例：<a href="#" onclick="quickSend('马天放'); return false;">马天放</a>

- 🎯 **[开始对弈](../play/index.html)**
  - 人机/真人/AI自对弈
  - 示例：<a href="#" onclick="quickSend('下棋'); return false;">下棋</a>

- 📊 **[分析对手](../opponent/index.html)**
  - 分析棋手棋谱和定式
  - 示例：<a href="#" onclick="quickSend('分析对手天启'); return false;">天启</a> <a href="#" onclick="quickSend('分析对手段誉'); return false;">段誉</a>

- 🔍 **[复盘分析](../review/index.html)**
  - AI复盘棋局
  - 示例：<a href="#" onclick="quickSend('复盘'); return false;">复盘</a>

- 📝 **[学习定式](../joseki/index.html)**
  - 探索/发现/挑战定式
  - 示例：<a href="#" onclick="quickSend('定式'); return false;">定式</a>

- 🧩 **[做题练习](../puzzle/index.html)**
  - 训练死活/手筋/官子等题型
  - 示例：<a href="#" onclick="quickSend('死活'); return false;">死活</a> <a href="#" onclick="quickSend('手筋'); return false;">手筋</a> <a href="#" onclick="quickSend('官子'); return false;">官子</a>

- 🎯 **[实战选点](../decision/index.html)**
  - 决策训练，形势判断
  - 示例：<a href="#" onclick="quickSend('选点'); return false;">选点</a>

- 📋 **[记录棋谱](../recorder/index.html)**
  - 记录对局，摆子出题
  - 示例：<a href="#" onclick="quickSend('记谱'); return false;">记谱</a>

- 🏆 **[查询赛事](../event/index.html)**
  - 云比赛查询，实时排行
  - 示例：<a href="#" onclick="quickSend('比赛'); return false;">比赛</a>

- 📥 **[抓取棋谱](../fetcher/index.html)**
  - 从分享链接抓谱，直播
  - 示例：<a href="../fetcher/index.html">抓谱</a> <a href="#" onclick="quickSend('直播'); return false;">直播</a>

---

💡 直接用自然语言告诉我您想做什么，我会自动识别您的意图！`;
    await this.messageService.renderAndStoreMessage(helpText, false);
  }
  /**
   * 处理未知意图
   */
  private async handleUnknown(): Promise<void> {
    const text = '抱歉,我不太理解您的意思,请换一种说法试试。';
    await this.messageService.renderAndStoreMessage(text, false);
  }
  /**
   * 新建会话
   */
  async newSession(): Promise<void> {
    await this.chatHistoryManager.createSession('新对话');
    console.info('已创建新会话');
  }
  /**
   * 显示历史记录
   */
  async showHistory(): Promise<void> {
    const sessions = await this.chatHistoryManager.getAllSessions();
    console.info(`共有 ${sessions.length} 个历史会话`);
    // TODO: 通过渲染器显示会话列表
  }
  /**
   * 清空所有历史
   */
  async clearAllHistory(): Promise<void> {
    await this.chatHistoryManager.clearAll();
    // 清空 UI 显示
    this.messageRenderer.clearMessages();
    console.info('已清空所有聊天历史');
  }
  /**
   * 导出历史记录
   */
  async exportHistory(): Promise<void> {
    try {
      const sessions = await this.chatHistoryManager.getAllSessions();
      if (sessions.length === 0) {
        const msg = '暂无历史记录可导出';
        await this.messageService.renderTransientMessage(msg);
        return;
      }
      // 收集所有会话和消息
      const exportData = [];
      for (const session of sessions) {
        const messages = await this.chatHistoryManager.loadSession(session.sessionId);
        exportData.push({
          sessionId: session.sessionId,
          title: session.data.title,
          createdAt: new Date(session.data.createdAt).toISOString(),
          updatedAt: new Date(session.data.updatedAt).toISOString(),
          messages: messages || [],
        });
      }
      // 通过导出服务保存
      const filename = `weiqi-chat-history-${new Date().toISOString().slice(0, 10)}.json`;
      
      if (this.exportService) {
        const result = await this.exportService.exportHistory(exportData, filename);
        
        if (!result.success) {
          const msg = `导出失败: ${result.error}`;
          await this.messageService.renderTransientMessage(msg);
          return;
        }
      } else {
        // Fallback: 直接使用 WebFileExporter
        const { WebFileExporter } = await import('../../infrastructure/utils/export/WebFileExporter');
        const exporter = new WebFileExporter();
        const json = JSON.stringify(exportData, null, 2);
        const result = await exporter.exportText(json, filename, { mimeType: 'application/json' });
        
        if (!result.success) {
          const msg = `导出失败: ${result.error}`;
          await this.messageService.renderTransientMessage(msg);
          return;
        }
      }
      const msg = `已导出 ${sessions.length} 个会话记录`;
      await this.messageService.renderTransientMessage(msg);
      console.info('已导出聊天历史');
    } catch (error) {
      console.error('导出历史记录失败:', error as Error);
      const msg = '导出历史记录失败,请稍后重试';
      await this.messageService.renderTransientMessage(msg);
    }
  }

  /**
   * 处理查询任务进度
   */
  public async handleQueryTaskProgress(entities: Record<string, any>): Promise<void> {
    await this.taskService.handleQueryTaskProgress(entities);
  }

  /**
   * 处理取消任务
   */
  public async handleCancelTask(entities: Record<string, any>): Promise<void> {
    await this.taskService.handleCancelTask(entities);
  }

  /**
   * 更新任务消息（由 TaskPollingManager 调用）
   */
  public async updateTaskMessage(taskId: string, newContent: string, taskCompleted?: boolean): Promise<void> {
    await this.taskService.updateTaskMessage(taskId, newContent, taskCompleted);
  }

  /**
   * 获取当前会话的所有消息
   * 
   * @returns 消息列表
   */
  public getMessages() {
    return this.chatHistoryManager.getMessages();
  }

}