import { MiniAppHostBridge } from '../../../../../application/mini-app/MiniAppHostBridge';
import type { MiniAppPuzzleService } from '../../../../../application/mini-app/MiniAppPuzzleService';
import type { MiniAppStore } from '../../../../../application/mini-app/MiniAppStore';
import { MiniAppSandbox, type MiniAppTheme } from './MiniAppSandbox';
import { MiniAppAudioController } from './MiniAppAudioController';
import { MiniAppP2PController } from './MiniAppP2PController';
import { MiniAppExecutionProgress } from './MiniAppExecutionProgress';
import { HostResourceInputDialog } from '../../components/HostResourceInputDialog';
import { HostMarkdownOutputDialog } from '../../components/HostMarkdownOutputDialog';
import { WebDialog } from '../../components/Dialog';
import type { IModelGateway } from '../../../../../application/model/IModelGateway';
import type { KvKit } from '../../../../../application/skill/kv/KvKit';
import type { SkillDeps } from '../../../../../application/chat/ChatUseCase';
import type { OperatorRegistry } from '../../../../../application/plugin/OperatorRegistry';
import type { GitHubToolKitProvider } from '../../../../../infrastructure/github/GitHubToolKitProvider';
import type { MiniAppExplainerService } from '../../../../../application/mini-app/MiniAppExplainerService';
import { MiniAppExplainerModelDialog } from './MiniAppExplainerModelDialog';
import { validateWebFetchUrl, type WebFetchToolDeps } from '../../../../../application/chat/WebFetchTool';
import { takeExternalFileHandoff } from '../../../../../application/chat/ExternalFileHandoff';

/** 小程序运行页：只按资源 ID 启动应用，不承担列表、安装或资源管理。 */
export class MiniAppPage {
  private readonly bridge: MiniAppHostBridge;
  private sandbox: MiniAppSandbox | null = null;
  private audio: MiniAppAudioController | null = null;
  private p2p: MiniAppP2PController | null = null;
  private progress: MiniAppExecutionProgress | null = null;
  private resourceInput: HostResourceInputDialog | null = null;
  private outputDialog: HostMarkdownOutputDialog | null = null;
  private initialExternalFile: File | null = null;
  private debugLogQueue: Promise<void> = Promise.resolve();
  private readonly dialog = new WebDialog();
  private explainerModelDialog: MiniAppExplainerModelDialog | null = null;
  private miniAppThemeActive = false;
  private readonly hostHtmlBackground = document.documentElement.style.backgroundColor;
  private readonly hostBodyBackground = document.body.style.backgroundColor;
  private readonly hostThemeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.getAttribute('content') ?? null;
  private readonly handlePageHide = (): void => this.closeApp();
  private readonly handlePageShow = (event: PageTransitionEvent): void => {
    // 从 BFCache 恢复时，旧 P2P 控制器已在 pagehide 释放；重新加载以创建干净会话。
    if (event.persisted) window.location.reload();
  };

  constructor(
    private readonly root: HTMLElement,
    private readonly store: MiniAppStore,
    gateway: IModelGateway,
    kv: KvKit,
    webTools: WebFetchToolDeps,
    skills: SkillDeps,
    operatorRegistry: OperatorRegistry,
    puzzleService?: MiniAppPuzzleService,
    githubToolKitProvider?: GitHubToolKitProvider,
    private readonly explainerService?: MiniAppExplainerService,
  ) {
    this.bridge = new MiniAppHostBridge(
      gateway, kv, webTools, skills, operatorRegistry,
      async (pageCount, limit) => {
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
      },
      puzzleService,
      githubToolKitProvider,
      explainerService,
    );
  }

  async init(): Promise<void> {
    window.addEventListener('pagehide', this.handlePageHide);
    window.addEventListener('pageshow', this.handlePageShow);
    const id = new URLSearchParams(window.location.search).get('id');
    if (!id) {
      this.showNotice('请从助手的「小程序」管理入口打开应用。');
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const externalFileKey = params.get('externalFileKey');
    if (externalFileKey) {
      try { this.initialExternalFile = await takeExternalFileHandoff(externalFileKey); }
      catch (error) { console.warn('读取外部文件交接失败：', error); }
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('externalFileKey');
      window.history.replaceState(window.history.state, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
    }
    this.root.textContent = '正在读取小程序数据……';
    await this.openApp(id, params.get('debug') === '1');
  }

  private async openApp(id: string, debug = false): Promise<void> {
    try {
      if (debug && !await this.store.getDebugSession(id)) {
        this.showNotice('临时调试会话不存在或已过期，请重新运行 miniapp_debug_run。');
        return;
      }
      const bundle = await Promise.race([
        this.store.get(id),
        new Promise<never>((_, reject) => {
          window.setTimeout(() => reject(new Error('读取小程序数据超时。请检查本地 IndexedDB 是否可用。')), 10_000);
        }),
      ]);
      if (!bundle) {
        this.showNotice(`找不到小程序：${id}。它可能已被卸载。`);
        return;
      }
      try { await this.store.markUsed(id); }
      catch (error) { console.warn(`记录小程序最近使用时间失败（${id}）：`, error); }
      this.closeApp();
      this.root.replaceChildren();
      const surface = this.element('section', 'mini-app-surface');
      this.root.append(surface);
      this.progress = new MiniAppExecutionProgress((executionId) => this.sandbox?.stopLLM(executionId));
      this.resourceInput = new HostResourceInputDialog(this.root);
      const hasExternalFile = this.initialExternalFile !== null;
      if (this.initialExternalFile) { this.resourceInput.seedFiles([this.initialExternalFile]); this.initialExternalFile = null; }
      this.outputDialog = new HostMarkdownOutputDialog(this.root, async (handoff) => {
        const draftKey = await this.bridge.createHandoff(handoff);
        window.location.assign('/assistant/chat.html?draftKey=' + encodeURIComponent(draftKey));
      });
      const audio = new MiniAppAudioController(id);
      this.audio = audio;
      const p2p = new MiniAppP2PController(audio);
      this.p2p = p2p;
      const p2pApi = p2p.createApi();
      p2pApi.onEvent((event) => this.sandbox?.emitP2PEvent(event));
      this.sandbox = new MiniAppSandbox(this.bridge.createApi(id, async (path, _label, query, handoff) => {
        if (typeof path !== 'string' || path.length > 2_048 || [...path].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
          throw new Error('导航路径不合法');
        }
        if (/^https?:\/\//i.test(path)) {
          // 外部导航是宿主的通用能力，不按具体小程序或业务站点维护域名白名单。
          // 复用 web_fetch 的公开 URL 校验，拒绝环回和私网字面地址。
          const external = new URL(validateWebFetchUrl(path));
          if (external.protocol !== 'https:') throw new Error('外部导航只允许 HTTPS 链接');
          window.location.assign(external.href);
          return;
        }
        if (!path.startsWith('/') || path.startsWith('//') || path.includes('..') || path.includes('\\')) {
          throw new Error('导航路径不合法');
        }
        const target = new URL(path, window.location.origin);
        if (target.origin !== window.location.origin) throw new Error('只允许打开宿主站内页面');
        const params = new URLSearchParams();
        if (query && typeof query === 'object' && !Array.isArray(query)) {
          for (const [key, value] of Object.entries(query)) {
            if (key.trim() && typeof value === 'string' && value.trim()) params.set(key.trim(), value.trim());
          }
        }
        params.forEach((value, key) => target.searchParams.set(key, value));
        if (handoff !== undefined) {
          if (target.pathname !== '/event/index.html' && target.pathname !== '/assistant/chat.html') {
            throw new Error('当前页面不支持接收小程序交接数据');
          }
          if (!handoff || typeof handoff !== 'object' || Array.isArray(handoff)) throw new Error('交接数据必须是对象');
          const draftKey = await this.bridge.createHandoff(handoff);
          target.searchParams.set('draftKey', draftKey);
        }
        window.location.assign(target.pathname + target.search + target.hash);
      }, (options) => this.resourceInput?.request(options) ?? Promise.resolve(null), async (request) => {
        this.progress?.dismiss();
        await this.outputDialog?.show(request);
      }, audio, p2pApi),
      (executionId) => this.progress?.begin(executionId),
      (executionId, event) => this.progress?.handle(executionId, event),
      (executionId, error, stopped) => this.progress?.finish(executionId, error, stopped),
      debug ? (entry) => {
        this.debugLogQueue = this.debugLogQueue.then(() => this.store.appendDebugDiagnostics(id, entry)).catch((error: unknown) => {
          console.warn('保存小程序调试诊断失败：', error);
        });
      } : undefined,
      (theme) => this.applyMiniAppTheme(theme));
      this.sandbox.mount(surface, bundle.files);
      if (id === 'ai-say-problem' && this.explainerService) {
        const modelVersion = this.element('button', 'mini-app-model-version', '结构化理解模型：读取中');
        modelVersion.type = 'button';
        modelVersion.setAttribute('aria-label', '选择结构化理解模型版本');
        modelVersion.style.cssText = 'position:absolute;top:8px;right:8px;z-index:20;padding:5px 9px;border:0;border-radius:999px;background:rgba(20,28,24,.82);color:#fff;font-size:11px;line-height:1.4;cursor:pointer;pointer-events:auto;';
        surface.append(modelVersion);
        this.explainerModelDialog = new MiniAppExplainerModelDialog(this.root, this.explainerService, model => {
          modelVersion.textContent = `结构化理解模型 v${model.version} · 切换`;
        });
        modelVersion.addEventListener('click', () => { void this.explainerModelDialog?.show(); });
        void this.explainerService.status().then(status => {
          modelVersion.textContent = status.available && status.model
            ? `结构化理解模型 v${status.model.version} · 切换`
            : '结构化理解模型不可用 · 管理';
        }).catch(() => { modelVersion.textContent = '结构化理解模型不可用 · 管理'; });
      }
      if (hasExternalFile) this.sandbox.notifyExternalFile();
      if (this.progress) surface.append(this.progress.element);
    } catch (error) {
      this.showNotice(this.errorText(error));
    }
  }

  private applyMiniAppTheme(theme: MiniAppTheme | null): void {
    if (theme === null) {
      this.resetMiniAppTheme();
      return;
    }
    const color = theme.backgroundColor ?? '#f1ecdf';
    document.documentElement.style.backgroundColor = color;
    document.body.style.backgroundColor = color;
    document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute('content', color);
    if (navigator.userAgent.includes('WeiqiApp')) {
      const payload = theme ? JSON.stringify({ statusBarStyle: theme.statusBarStyle }) : JSON.stringify({ reset: true });
      try {
        window.prompt(`miniapp-theme:set:${payload}`);
        this.miniAppThemeActive = theme !== null;
      } catch (error) { console.warn('同步小程序状态栏主题失败：', error); }
    }
  }

  private resetMiniAppTheme(): void {
    if (this.miniAppThemeActive && navigator.userAgent.includes('WeiqiApp')) {
      try { window.prompt('miniapp-theme:set:{"reset":true}'); }
      catch (error) { console.warn('恢复宿主状态栏主题失败：', error); }
    }
    this.miniAppThemeActive = false;
    document.documentElement.style.backgroundColor = this.hostHtmlBackground;
    document.body.style.backgroundColor = this.hostBodyBackground;
    const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (themeColor) {
      if (this.hostThemeColor === null) themeColor.removeAttribute('content');
      else themeColor.setAttribute('content', this.hostThemeColor);
    }
  }

  private showNotice(message: string): void {
    this.closeApp();
    this.root.replaceChildren();
    this.root.append(this.element('p', 'mini-app-empty', message));
  }

  private closeApp(): void {
    this.explainerModelDialog?.close();
    this.explainerModelDialog = null;
    this.resetMiniAppTheme();
    this.sandbox?.unmount();
    this.sandbox = null;
    this.audio?.dispose();
    this.audio = null;
    this.p2p?.dispose();
    this.p2p = null;
    this.progress?.dispose();
    this.progress = null;
    this.resourceInput?.dispose();
    this.resourceInput = null;
    this.outputDialog?.dispose();
    this.outputDialog = null;
  }

  private element<K extends keyof HTMLElementTagNameMap>(
    tag: K, className = '', text = '',
  ): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }


  private errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
