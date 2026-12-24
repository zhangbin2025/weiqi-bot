/**
 * AI 助手页面
 * @module presentation/adapters/web/pages/assistant/AssistantPage
 */
import { AssistantUseCase } from '../../../../../application/assistant/AssistantUseCase';
import { JumpDecision } from '../../../../../application/assistant/JumpDecision';
import { ChatHistoryManager } from '../../../../../application/assistant/ChatHistoryManager';
import { createMessageId } from '../../../../../application/assistant/MessageId';
import { FavoriteService } from '../../../../../services/favorite/FavoriteService';
import { SessionService } from '../../../../../services/session/SessionService';
import { ManagementService } from '../../../../../services/management/ManagementService';
import { WebStorageService } from '../../../../../services/storage/WebStorageService';
import { AppStorageService } from '../../../../../services/storage/AppStorageService';
import { StorageBrowserService } from '../../../../../services/storage/StorageBrowserService';
import { DebugService } from '../../../../../services/debug/DebugService';
import { PerformanceBrowserService } from '../../../../../services/performance/PerformanceBrowserService';
import { IndexedDBAdapter } from '../../../../../infrastructure/storage/adapters/web/IndexedDBAdapter';
import { LocalStorageCacheAdapter } from '../../../../../infrastructure/storage/adapters/web/LocalStorageCacheAdapter';
import { EntityExtractor } from '../../../../../domain/intent/EntityExtractor';
import { AssistantRenderer } from './AssistantRenderer';
import { UIController } from './UIController';
import { LLMConfigureDialog } from './LLMConfigureDialog';
import { NetworkProxyConfigureDialog } from './NetworkProxyConfigureDialog';
import { loadNetworkProxyConfig } from '../../../../../infrastructure/config/NetworkProxyConfig';
import { TaskPollingManager } from './TaskPollingManager';
import type { ChatMessage } from '../../../../../application/assistant/ChatHistoryManager';
import { ExportService } from '../../../../../services/export/ExportService';
import { WebFileExporter } from '../../../../../infrastructure/utils/export/WebFileExporter';
import { WebDialog } from '../../components/Dialog';
import { DEFAULT_REMOTE_BASE } from '../../../../../infrastructure/network/core/ServerConfig';
import type { IStorageService } from '../../../../../services/storage/IStorageService';

/**
 * AI 助手页面
 * 组合各模块，初始化应用
 */
export class AssistantPage {

  private useCase: AssistantUseCase;
  private renderer: AssistantRenderer;
  private uiController: UIController;
  private chatHistoryManager: ChatHistoryManager;
  private sessionService: SessionService; // SessionService 实例
  private remoteBase: string = DEFAULT_REMOTE_BASE;
  private managementService: ManagementService; // 管理服务
  private taskPollingManager: TaskPollingManager; // 任务轮询管理器
  private llmConfigureDialog = new LLMConfigureDialog(() => {
    void this.useCase.showLLMStatus();
  });
  private networkProxyConfigureDialog = new NetworkProxyConfigureDialog(() => {
    const config = loadNetworkProxyConfig();
    const enabled = config.enabled && !!config.host && !!config.port;
    const authConfigured = !!(config.username || config.password);
    void this.renderAndStoreMessage([
      '🌐 **本机网络代理状态**',
      '',
      enabled ? '- 状态：🟢 已启用（HTTP 代理）' : '- 状态：⚪ 已关闭（系统默认）',
      config.host && config.port ? '- 服务器：' + config.host + ':' + config.port : '- 服务器：未配置',
      authConfigured ? '- 认证：已配置凭据' : '- 认证：未配置',
      '',
      '- 配置：/proxy configure',
      '- 启用：/proxy on　·　关闭：/proxy off',
      '- 代理支持转发 HTTP 和 HTTPS 网站请求。',
    ].join('\\n'));
  });
  
  // 懒加载：待渲染的历史消息
  private pendingMessages: ChatMessage[] = [];
  private readonly INITIAL_RENDER_COUNT = 30; // 默认显示最后 30 条
  private readonly LOAD_MORE_BATCH = 20; // 每次向上滚动加载 20 条

  private isLoadingMore = false;

  private incomingUrlHandler?: (url: string) => Promise<'fetcher' | 'chat' | 'unsupported' | 'unavailable'>;

  setIncomingUrlHandler(
    handler: (url: string) => Promise<'fetcher' | 'chat' | 'unsupported' | 'unavailable'>,
  ): void {
    this.incomingUrlHandler = handler;
  }

  /** 渲染并落盘一条页面级消息；DOM 删除标识与历史记录共用 messageId。 */
  private async renderAndStoreMessage(message: string): Promise<void> {
    const messageId = createMessageId();
    await this.renderer.renderMessage(
      message, false, null, null, undefined, undefined, false, undefined, undefined,
      undefined, undefined, undefined, true, messageId,
    );
    await this.chatHistoryManager.addMessage({ messageId, role: 'assistant', content: message });
  }
  
  constructor() {
    this.renderer = new AssistantRenderer();
    this.chatHistoryManager = null as any; // 先初始化为 null，在 init() 中真正初始化
    this.sessionService = null as any; // 先初始化为 null，在 init() 中真正初始化
    this.managementService = new ManagementService({ remoteBase: this.remoteBase }); // 创建管理服务
    
    // 创建存储服务（根据环境判断）
    const storageService = this.createStorageService();
    
    // 创建存储浏览服务
    const storageBrowserService = new StorageBrowserService({ storageService, fileExporter: new WebFileExporter() });
    
    // 创建调试服务和性能浏览服务（仅 App 环境）
    const debugService = new DebugService();
    const performanceBrowserService = new PerformanceBrowserService({ debugService });
    
    // 创建导出服务
    const fileExporter = new WebFileExporter();
    const exportService = new ExportService(fileExporter);
    
    // 创建对话框
    const dialog = new WebDialog();
    
    const jumpDecision = new JumpDecision();
    const entityExtractor = new EntityExtractor();
    this.useCase = new AssistantUseCase({
      messageRenderer: this.renderer,
      jumpDecision,
      entityExtractor,
      chatHistoryManager: null as any, // 先传 null，后面会更新
      managementService: this.managementService, // 传入管理服务
      remoteBase: this.remoteBase,
      storageService, // 传入存储服务
      storageBrowserService, // 传入存储浏览服务
      performanceBrowserService, // 传入性能浏览服务
      exportService, // 传入导出服务
      dialog, // 传入对话框
      openLLMConfigureDialog: () => this.llmConfigureDialog.open(),
      openProxyConfigureDialog: () => this.networkProxyConfigureDialog.open(),
    });
    this.uiController = new UIController({
      useCase: this.useCase,
      onSendMessage: (text) => this.handleSendMessage(text),
      sessionService: null as any, // 先传 null，后面会更新
      managementService: this.managementService, // 传入管理服务
    });
    
    // 创建任务轮询管理器（在 useCase 初始化之后）
    this.taskPollingManager = new TaskPollingManager(this.renderer, this.useCase);
  }
  
  /**
   * 初始化远程服务器基础 URL
   * App 环境下从原生桥接获取，Web 环境下使用默认值
   */
  private async initRemoteBase(): Promise<void> {
    const isApp = typeof navigator !== 'undefined' && navigator.userAgent.includes('WeiqiApp');
    if (isApp) {
      try {
        const configResponse = await (window as any).prompt('config:get');
        if (configResponse) {
          const config = JSON.parse(configResponse);
          if (config.remoteBase) {
            this.remoteBase = config.remoteBase;
            // 更新已创建的 ManagementService 和 CommandHandler
            (this.managementService as any).remoteBase = this.remoteBase;
            (this.useCase as any).commandHandler.remoteBase = this.remoteBase;
          }
        }
      } catch (e) {
        console.warn('[AssistantPage] Failed to get remoteBase from bridge, using default:', e);
      }
    }
  }

  /**
   * 创建存储服务（根据环境判断）
   */
  private createStorageService(): IStorageService {
    // 检测是否在 App 环境中
    const isApp = typeof navigator !== 'undefined' && navigator.userAgent.includes('WeiqiApp');
    
    if (isApp) {
      return new AppStorageService();
    } else {
      return new WebStorageService();
    }
  }
  /**
   * 初始化页面
   */
  async init(): Promise<void> {
    // App 环境：从桥接获取 remoteBase
    await this.initRemoteBase();
    // 初始化 SessionService
    await this.initSessionService();
    // 先初始化存储和历史管理器
    await this.initChatHistoryManager();
    // 然后初始化用例
    await this.useCase.init();
    
    this.uiController.enableInput();
    this.uiController.init();
    // 最后加载最近会话
    await this.loadRecentSession();
    
    // 暴露全局方法，让 Android 可以通过 JS 调用来发送消息
    (window as any).assistantSendMessage = (message: string) => {
      void this.handleSendMessage(message);
    };
    
    // 监听 taskIdClick 事件
    document.addEventListener('taskIdClick', ((event: CustomEvent) => {
      const { taskId } = event.detail;
      this.useCase.handleQueryTaskProgress({ taskId });
    }) as EventListener);
    
    // 监听 cancelTaskClick 事件
    document.addEventListener('cancelTaskClick', ((event: CustomEvent) => {
      const { taskId } = event.detail;
      this.useCase.handleCancelTask({ taskId });
    }) as EventListener);
    
    // 监听 addCancelButton 事件
    document.addEventListener('addCancelButton', ((event: CustomEvent) => {
      const { taskId } = event.detail;
      this.renderer.addCancelButton(taskId);
    }) as EventListener);
    
    // 启动任务定时扫描
    this.taskPollingManager.startScanning();
    
    // 监听页面可见性变化，页面重新可见时立即扫描一次
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.taskPollingManager.scanNow();
      }
    });
    
    // 监听 pageshow 事件（从缓存恢复或前进/后退）
    window.addEventListener('pageshow', (event) => {
      this.taskPollingManager.scanNow();
    });
    
    // 监听 focus 事件（窗口获得焦点）
    window.addEventListener('focus', () => {
      this.taskPollingManager.scanNow();
    });
    
    // 页面卸载时停止扫描
    window.addEventListener('beforeunload', () => {
      this.taskPollingManager.stopScanning();
    });
    
    // 检查 URL 参数中是否有 taskId
    const urlParams = new URLSearchParams(window.location.search);
    const taskId = urlParams.get('taskId');
    
    if (taskId) {
      // 延迟一点，确保消息块已渲染
      setTimeout(() => this.handleTaskIdNavigation(taskId), 500);
    }
    
    // 检查 URL 参数中是否有 scheduleId
    const scheduleId = urlParams.get('scheduleId');
    
    if (scheduleId) {
      // 周期性任务：查询最后一次执行结果
      setTimeout(() => this.handleScheduleIdNavigation(scheduleId), 500);
    }
    
    // 检查 URL 参数中是否有 text（自动发送消息）
    const text = urlParams.get('text');
    
    if (text) {
      // 延迟一点，确保页面完全初始化
      setTimeout(() => this.handleTextNavigation(text), 500);
    }

    // 检查版本更新（App 环境下异步检查，不阻塞主流程）
    this.checkForUpdate();
  }
  
  /**
   * 处理 taskId 导航（从通知跳转）
   */
  private async handleTaskIdNavigation(taskId: string): Promise<void> {
    // 从历史聊天记录中检查 taskId 是否存在
    const taskExists = this.chatHistoryManager.hasTaskId(taskId);
    
    if (taskExists) {
      
      // 在 DOM 中查找对应的消息块
      const element = document.querySelector(`[data-task-id="${taskId}"]`);
      if (element) {
        element.scrollIntoView({ behavior: 'smooth', block: 'center' });
        element.classList.add('highlight-message');
        setTimeout(() => element.classList.remove('highlight-message'), 2000);
      } else {
        setTimeout(() => {
          const retryElement = document.querySelector(`[data-task-id="${taskId}"]`);
          if (retryElement) {
            retryElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
            retryElement.classList.add('highlight-message');
            setTimeout(() => retryElement.classList.remove('highlight-message'), 2000);
          }
        }, 100);
      }
    } else {
      await this.useCase.handleQueryTaskProgress({ taskId });
    }
    
    // 去掉 URL 参数，避免返回时重复触发
    const newUrl = window.location.pathname;
    window.history.replaceState({}, '', newUrl);
  }
  
  /**
   * 处理 scheduleId 导航（从周期性任务通知跳转）
   */
  private async handleScheduleIdNavigation(scheduleId: string): Promise<void> {
    
    try {
      // 查询 scheduleStore 获取最后一次执行结果
      const schedule = await window.TaskBridge?.getSchedule(scheduleId);
      
      if (schedule && schedule.lastResult) {
        // 显示执行结果
        const message = `✅ ${schedule.lastResult.title || '任务完成'}\n\n${schedule.lastResult.message || '任务已成功完成'}`;
        await this.renderAndStoreMessage(message);
      } else {
        // 没有执行结果
        const message = '暂无执行结果';
        await this.renderAndStoreMessage(message);
      }
    } catch (error) {
      console.error(`[AssistantPage] 查询周期性任务失败:`, error);
      const message = `查询周期性任务失败: ${error instanceof Error ? error.message : '未知错误'}`;
      await this.renderAndStoreMessage(message);
    }
    
    // 去掉 URL 参数，避免返回时重复触发
    const newUrl = window.location.pathname;
    window.history.replaceState({}, '', newUrl);
  }
  
  /**
   * 处理 text 导航（自动发送消息）
   */
  private async handleTextNavigation(text: string): Promise<void> {
    
    // 发送消息
    await this.handleSendMessage(text);
    
    // 去掉 URL 参数，避免返回时重复触发
    const newUrl = window.location.pathname;
    window.history.replaceState({}, '', newUrl);
  }
  
  private async initSessionService(): Promise<void> {
    try {
      // 创建 CacheStorage
      const cacheStorage = new LocalStorageCacheAdapter('weiqi-session');
      // 检查是否可用
      if (!cacheStorage.isAvailable()) {
        console.warn('localStorage 不可用，SessionService 将使用内存缓存');
        return;
      }
      // 创建 SessionService
      this.sessionService = new SessionService(cacheStorage);
      await this.sessionService.initialize();
      // 更新 UIController 的 sessionService 引用
      (this.uiController as any).sessionService = this.sessionService;
      // 更新 AssistantUseCase 的 sessionService 引用
      this.useCase.setSessionService(this.sessionService);
    } catch (error) {
      // localStorage 不可用时，静默失败
      // SessionService 是可选功能，不影响核心功能
    }
  }
  private createChatHistoryManager(): ChatHistoryManager {
    const storage = new IndexedDBAdapter<{ id: string; category: string; key: string; createdAt: number; }>(
      'weiqi-assistant',
      'favorites'
    );
    const favoriteService = new FavoriteService(storage);
    return new ChatHistoryManager(favoriteService);
  }
  private async initChatHistoryManager(): Promise<void> {
    try {
      // 创建并初始化存储
      const storage = new IndexedDBAdapter<{ id: string; category: string; key: string; createdAt: number; }>(
        'weiqi-assistant',
        'favorites'
      );
      await storage.initialize();
      // 创建服务和管理器
      const favoriteService = new FavoriteService(storage);
      this.chatHistoryManager = new ChatHistoryManager(favoriteService);
      this.renderer.setMessageActions({
        onDelete: (role, content, timestamp, messageId) =>
          this.chatHistoryManager.deleteMessage(role, content, timestamp, messageId),
      });
      // 更新 useCase 中的 chatHistoryManager
      this.useCase.setChatHistoryManager(this.chatHistoryManager);
      // console.info('聊天历史管理器初始化成功');
    } catch (error) {
      // console.error('初始化聊天历史管理器失败:', error as Error);
    }
  }
  private async loadRecentSession(): Promise<void> {
    try {
      const sessions = await this.chatHistoryManager.getAllSessions();
      if (sessions.length > 0) {
        const recentSession = sessions.sort((a, b) => b.data.updatedAt - a.data.updatedAt)[0];
        if (!recentSession) return;
        const messages = await this.chatHistoryManager.loadSession(recentSession.sessionId);
        if (messages && messages.length > 0) {
          const sortedMessages = messages.sort((a, b) => a.timestamp - b.timestamp);
          
          // 分割：最后 N 条立即渲染，更早的延迟加载
          const renderCount = Math.min(this.INITIAL_RENDER_COUNT, sortedMessages.length);
          const initialMessages = sortedMessages.slice(-renderCount);
          this.pendingMessages = sortedMessages.slice(0, -renderCount);
          
          for (const msg of initialMessages) {
            await this.renderer.renderMessage(
              msg.content,
              msg.role === 'user',
              msg.intent,
              msg.entities,
              msg.actionUrl,
              msg.actionText,
              false,
              msg.taskId,
              msg.timestamp,
              msg.variant, undefined, undefined, true, msg.messageId
            );
          }
          
          // 如果有待加载的消息，设置懒加载
          if (this.pendingMessages.length > 0) {
            this.setupLazyLoad();
          }
          
          // 加载完成后，延迟滚动到底部最新消息
          // 多次尝试滚动，覆盖异步 markdown 渲染导致高度变化的情况
          const chatContainer = document.getElementById('chatContainer');
          if (chatContainer) {
            const tryScroll = (attempts: number) => {
              chatContainer.scrollTop = chatContainer.scrollHeight;
              if (attempts > 1) {
                setTimeout(() => tryScroll(attempts - 1), 200);
              }
            };
            tryScroll(4);
          }
        }
      }
    } catch (error) {
      // console.error('加载历史会话失败:', error as Error);
    }
  }
  
  /**
   * 设置向上滚动懒加载
   */
  private setupLazyLoad(): void {
    const chatContainer = document.getElementById('chatContainer');
    if (!chatContainer) return;
    
    const onScroll = () => {
      if (this.isLoadingMore || this.pendingMessages.length === 0) return;
      if (chatContainer.scrollTop < 50) {
        this.loadMoreMessages();
      }
    };
    
    chatContainer.addEventListener('scroll', onScroll, { passive: true });
  }
  
  /**
   * 向上滚动时加载更多历史消息
   */
  private async loadMoreMessages(): Promise<void> {
    if (this.isLoadingMore || this.pendingMessages.length === 0) return;
    this.isLoadingMore = true;
    
    const chatContainer = document.getElementById('chatContainer');
    if (!chatContainer) {
      this.isLoadingMore = false;
      return;
    }
    
    // 显示加载指示器
    const indicator = document.getElementById('loadMoreIndicator');
    if (indicator) indicator.style.display = 'flex';
    
    // 记录当前滚动位置
    const prevScrollHeight = chatContainer.scrollHeight;
    const prevScrollTop = chatContainer.scrollTop;
    
    // 从 pendingMessages 尾部取一批（紧邻当前显示消息之前的）
    const batch = this.pendingMessages.splice(-this.LOAD_MORE_BATCH);
    
    // 正序插入（prepend 每条消息插到顶部，先插的会被推到下面）
    // 要保持时间正序：最早的消息先 prepend（插到最顶部），后来的插在它下面
    // 但 prependMessage 是 insertBefore(firstMessage)，每次都插在当前第一条之前
    // 所以应该倒序插入：最新的一条先插（插在当前顶部消息之前），最早的最后插（插在最上面）
    for (let i = batch.length - 1; i >= 0; i--) {
      const msg = batch[i];
      if (!msg) continue;
      await this.renderer.prependMessage(
        msg.content,
        msg.role === 'user',
        msg.intent,
        msg.entities,
        msg.actionUrl,
        msg.actionText,
        msg.taskId,
        msg.timestamp,
        msg.variant, msg.messageId
      );
    }
    
    // 恢复滚动位置（新内容加在上方，scrollTop 要相应增加）
    const newScrollHeight = chatContainer.scrollHeight;
    chatContainer.scrollTop = prevScrollTop + (newScrollHeight - prevScrollHeight);
    
    // 隐藏加载指示器
    if (indicator) indicator.style.display = 'none';
    
    this.isLoadingMore = false;
  }
  /**
   * 检查版本更新（App 环境下比较远程版本和本地版本）
   */
  private async checkForUpdate(): Promise<void> {
    const isApp = typeof navigator !== 'undefined' && navigator.userAgent.includes('WeiqiApp');
    if (!isApp) return;

    try {
      const [localVersion, remoteVersion] = await Promise.all([
        this.managementService.getVersion(),
        this.managementService.getRemoteVersion(),
      ]);

      if (remoteVersion.version === '未知' || localVersion.version === '未知') return;
      if (remoteVersion.version <= localVersion.version) return;

      // 有新版本 → 在标题栏追加更新提示（固定在顶部，不会被聊天滚动隐藏）
      const header = document.querySelector('.wechat-header');
      if (header) {
        const hint = document.createElement('span');
        hint.className = 'update-hint';
        hint.style.cssText = 'color: rgba(255,255,255,0.9); font-size: 12px; cursor: pointer; text-decoration: underline; text-underline-offset: 2px;';
        hint.textContent = ' · 有新版本，点击更新';
        hint.onclick = () => {
          this.handleSendMessage('/version upgrade web');
        };
        const title = header.querySelector('h1');
        if (title) {
          title.appendChild(hint);
        } else {
          header.appendChild(hint);
        }
      }
    } catch (error) {
      // 静默失败，不影响正常使用
      console.warn('[AssistantPage] 版本检查失败:', error);
    }
  }

  private async handleSendMessage(text: string): Promise<void> {
    const candidate = text.trim().replace(/^Shared content:\s*/i, '').trim();
    let url: URL | null = null;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') url = parsed;
    } catch {
      // 普通文本继续走原 Assistant 流程。
    }

    if (url && this.incomingUrlHandler) {
      const result = await this.incomingUrlHandler(url.toString());
      if (result === 'fetcher' || result === 'chat') return;
      const message = result === 'unsupported'
        ? `识别到这是棋谱平台链接，但当前运行环境暂时无法处理。请在支持该平台的环境中打开：\n\n${url.toString()}`
        : `当前尚未接入 LLM，暂时无法分析这个网页链接。请先配置 LLM，之后可以重新发送：\n\n${url.toString()}`;
      await this.renderAndStoreMessage(message);
      return;
    }

    await this.useCase.sendMessage(text);
  }
}
