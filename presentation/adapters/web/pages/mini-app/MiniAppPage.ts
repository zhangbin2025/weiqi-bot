import { MiniAppHostBridge } from '../../../../../application/mini-app/MiniAppHostBridge';
import type { MiniAppStore } from '../../../../../application/mini-app/MiniAppStore';
import { MiniAppSandbox } from './MiniAppSandbox';
import { MiniAppExecutionProgress } from './MiniAppExecutionProgress';
import type { IModelGateway } from '../../../../../application/model/IModelGateway';
import type { KvKit } from '../../../../../application/skill/kv/KvKit';
import type { SkillDeps } from '../../../../../application/chat/ChatUseCase';
import type { OperatorRegistry } from '../../../../../application/plugin/OperatorRegistry';
import type { WebFetchToolDeps } from '../../../../../application/chat/WebFetchTool';

/** 小程序运行页：只按资源 ID 启动应用，不承担列表、安装或资源管理。 */
export class MiniAppPage {
  private readonly bridge: MiniAppHostBridge;
  private sandbox: MiniAppSandbox | null = null;
  private progress: MiniAppExecutionProgress | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly store: MiniAppStore,
    gateway: IModelGateway,
    kv: KvKit,
    webTools: WebFetchToolDeps,
    skills: SkillDeps,
    operatorRegistry: OperatorRegistry,
  ) {
    this.bridge = new MiniAppHostBridge(gateway, kv, webTools, skills, operatorRegistry);
  }

  async init(): Promise<void> {
    const id = new URLSearchParams(window.location.search).get('id');
    if (!id) {
      this.showNotice('请从助手的「小程序」管理入口打开应用。');
      return;
    }
    this.root.textContent = '正在读取小程序数据……';
    await this.openApp(id);
  }

  private async openApp(id: string): Promise<void> {
    try {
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
      this.closeApp();
      this.root.replaceChildren();
      const surface = this.element('section', 'mini-app-surface');
      this.root.append(surface);
      this.progress = new MiniAppExecutionProgress();
      this.sandbox = new MiniAppSandbox(this.bridge.createApi(id, async (path, _label, query, handoff) => {
        if (typeof path !== 'string' || path.length > 2_048 || [...path].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
          throw new Error('导航路径不合法');
        }
        if (path.startsWith('https://')) {
          const external = new URL(path);
          if (external.hostname !== 'www.baidu.com' || external.pathname !== '/s'
            || external.username || external.password || !external.searchParams.get('wd')
            || [...external.searchParams.keys()].some(key => key !== 'wd')) {
            throw new Error('仅允许通过宿主打开百度关键词搜索');
          }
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
          if (target.pathname !== '/event/index.html') throw new Error('结构化草稿只允许交接到云比赛页面');
          if (!handoff || typeof handoff !== 'object' || Array.isArray(handoff)) throw new Error('交接数据必须是对象');
          const draftKey = await this.bridge.createHandoff(handoff);
          target.searchParams.set('draftKey', draftKey);
        }
        window.location.assign(target.pathname + target.search + target.hash);
      }),
      (executionId) => this.progress?.begin(executionId),
      (executionId, event) => this.progress?.handle(executionId, event),
      (executionId, error) => this.progress?.finish(executionId, error));
      this.sandbox.mount(surface, bundle.files);
      if (this.progress) surface.append(this.progress.element);
    } catch (error) {
      this.showNotice(this.errorText(error));
    }
  }

  private showNotice(message: string): void {
    this.closeApp();
    this.root.replaceChildren();
    this.root.append(this.element('p', 'mini-app-empty', message));
  }

  private closeApp(): void {
    this.sandbox?.unmount();
    this.sandbox = null;
    this.progress?.dispose();
    this.progress = null;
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
