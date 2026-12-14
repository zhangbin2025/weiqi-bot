import { MiniAppHostBridge } from '../../../../../application/mini-app/MiniAppHostBridge';
import { MiniAppStore } from '../../../../../application/mini-app/MiniAppStore';
import { MiniAppSandbox } from './MiniAppSandbox';
import type { IModelGateway } from '../../../../../application/model/IModelGateway';
import type { KvService } from '../../../../../application/skill/kv/KvService';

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
    await this.showList();
  }

  private async showList(): Promise<void> {
    this.closeApp();
    this.root.replaceChildren();
    const header = this.element('header', 'mini-app-header');
    const title = this.element('h1', '', '我的小程序');
    const develop = this.link('../assistant/chat.html', '用 AI 创建或修改');
    header.append(title, develop);
    this.root.append(header);

    const list = this.element('section', 'mini-app-list');
    this.root.append(list);
    try {
      const apps = await this.store.list();
      if (apps.length === 0) {
        list.append(this.element('p', 'mini-app-empty', '还没有小程序。进入 AI 对话，切换到「开发」角色，让 LLM 帮你创建第一个小程序。'));
        return;
      }
      for (const app of apps) {
        const card = this.element('article', 'mini-app-card');
        const name = this.element('h2', '', app.name);
        const description = this.element('p', '', app.description);
        const meta = this.element('small', '', `v${app.version} · ${app.id}`);
        const open = this.element('button', '', '打开');
        open.type = 'button';
        open.addEventListener('click', () => { void this.openApp(app.id); });
        card.append(name, description, meta, open);
        list.append(card);
      }
    } catch (error) {
      list.append(this.element('p', 'mini-app-error', this.errorText(error)));
    }
  }

  private async openApp(id: string): Promise<void> {
    try {
      const bundle = await this.store.get(id);
      if (!bundle) {
        await this.showList();
        return;
      }
      this.closeApp();
      this.root.replaceChildren();
      const header = this.element('header', 'mini-app-header');
      const back = this.element('button', '', '‹ 返回小程序');
      back.type = 'button';
      back.addEventListener('click', () => { void this.showList(); });
      header.append(back, this.element('h1', '', bundle.manifest.name));
      const surface = this.element('section', 'mini-app-surface');
      this.root.append(header, surface);
      this.sandbox = new MiniAppSandbox(this.bridge.createApi(id));
      this.sandbox.mount(surface, bundle.html);
    } catch (error) {
      await this.showList();
      this.root.append(this.element('p', 'mini-app-error', this.errorText(error)));
    }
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
