import { MiniAppHostBridge } from '../../../../../application/mini-app/MiniAppHostBridge';
import type { MiniAppStore } from '../../../../../application/mini-app/MiniAppStore';
import { MiniAppSandbox } from './MiniAppSandbox';
import type { IModelGateway } from '../../../../../application/model/IModelGateway';
import type { KvService } from '../../../../../application/skill/kv/KvService';

/** 小程序运行页：只按资源 ID 启动应用，不承担列表、安装或资源管理。 */
export class MiniAppPage {
  private readonly bridge: MiniAppHostBridge;
  private sandbox: MiniAppSandbox | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly store: MiniAppStore,
    gateway: IModelGateway,
    kv: KvService,
  ) {
    this.bridge = new MiniAppHostBridge(gateway, kv);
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
      const header = this.element('header', 'mini-app-header');
      const back = this.link('../assistant/chat.html', '‹ 返回助手');
      header.append(back, this.element('h1', '', bundle.manifest.name));
      const surface = this.element('section', 'mini-app-surface');
      this.root.append(header, surface);
      this.sandbox = new MiniAppSandbox(this.bridge.createApi(id));
      this.sandbox.mount(surface, bundle.html);
    } catch (error) {
      this.showNotice(this.errorText(error));
    }
  }

  private showNotice(message: string): void {
    this.closeApp();
    this.root.replaceChildren();
    const header = this.element('header', 'mini-app-header');
    header.append(this.link('../assistant/chat.html', '‹ 返回助手'));
    this.root.append(header, this.element('p', 'mini-app-empty', message));
  }

  private closeApp(): void {
    this.sandbox?.unmount();
    this.sandbox = null;
  }

  private element<K extends keyof HTMLElementTagNameMap>(
    tag: K, className = '', text = '',
  ): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  private link(href: string, text: string): HTMLAnchorElement {
    const node = this.element('a', '', text);
    node.href = href;
    return node;
  }

  private errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
