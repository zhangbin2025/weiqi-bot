import type { MiniAppStore } from '@application/mini-app/MiniAppStore';
import type {
  MiniAppCatalogItem, MiniAppCatalogService,
} from '@services/mini-app-catalog/MiniAppCatalogService';
import type { WebDialog } from '../../../components/Dialog';

export interface ChatMiniAppControllerDeps {
  dialog: WebDialog;
  closeMenu(): void;
  getStore(): MiniAppStore | undefined;
  getCatalog(): MiniAppCatalogService | undefined;
  createAction(label: string, onClick: () => void, extraClass?: string): HTMLButtonElement;
}

/** 小程序资源管理面板；管理入口与插件、技能一致，运行时由独立 sandbox 页面承载。 */
export class ChatMiniAppController {
  private tab: 'local' | 'online' = 'local';
  private sequence = 0;
  private notice: { text: string; error: boolean } | undefined;

  constructor(private readonly deps: ChatMiniAppControllerDeps) {}

  async showPanel(): Promise<void> {
    this.deps.closeMenu();
    this.tab = 'local';
    void this.deps.dialog.show({
      type: 'custom',
      title: '小程序管理',
      content:
        '<div class="plugin-panel" id="miniAppPanelRoot">'
        + '<div class="plugin-panel__tabs" id="miniAppPanelTabs">'
        + '<button type="button" class="plugin-panel__tab" data-tab="local">我的小程序</button>'
        + '<button type="button" class="plugin-panel__tab" data-tab="online">在线小程序</button>'
        + '</div>'
        + '<div class="plugin-panel__body" id="miniAppPanelBody"></div>'
        + '</div>',
      buttons: [{ id: 'close', text: '关闭' }],
    });
    document.getElementById('miniAppPanelTabs')
      ?.querySelectorAll<HTMLButtonElement>('.plugin-panel__tab')
      .forEach((button) => {
        button.addEventListener('click', () => {
          const tab = button.dataset['tab'];
          if (tab === 'local' || tab === 'online') {
            this.tab = tab;
            // 在线资源切换时绕过浏览器缓存，确保能看到刚发布的目录和小程序内容。
            void this.refreshPanel(tab === 'online');
          }
        });
      });
    await this.refreshPanel();
  }

  async refreshPanel(noStore = false): Promise<void> {
    const sequence = ++this.sequence;
    const root = document.getElementById('miniAppPanelRoot');
    const body = document.getElementById('miniAppPanelBody');
    if (!root || !body) return;
    root.querySelectorAll<HTMLButtonElement>('.plugin-panel__tab')
      .forEach((button) => button.classList.toggle('plugin-panel__tab--active', button.dataset['tab'] === this.tab));
    if (this.tab === 'online') await this.showOnline(body, sequence, noStore);
    else await this.showLocal(body, sequence);
  }

  private async showLocal(body: HTMLElement, sequence: number): Promise<void> {
    body.replaceChildren();
    const store = this.deps.getStore();
    if (!store) {
      body.append(this.message('小程序存储尚未就绪。', true));
      return;
    }
    try {
      const apps = await store.list();
      if (!this.isCurrent(sequence, body)) return;
      if (apps.length === 0) {
        body.append(this.message('还没有小程序。可以切换到「在线小程序」安装，或在「开发」角色中让 LLM 创建。'));
        this.applyNotice(body);
        return;
      }
      for (const app of apps) {
        const card = this.card(app.name, app.description, `v${app.version} · ${app.id}`);
        const actions = document.createElement('div');
        actions.className = 'plugin-panel__actions';
        const uninstallButton = this.deps.createAction('卸载', () => {
          void this.uninstall(app.id, card, body, uninstallButton);
        });
        actions.append(
          this.deps.createAction('打开', () => this.openApp(app.id), 'plugin-panel__primary'),
          uninstallButton,
        );
        card.append(actions);
        body.append(card);
      }
    } catch (error) {
      body.append(this.message(`读取本地小程序失败：${this.errorText(error)}`, true));
    }
    this.applyNotice(body);
  }

  private async showOnline(body: HTMLElement, sequence: number, noStore: boolean): Promise<void> {
    body.replaceChildren();
    const catalog = this.deps.getCatalog();
    if (!catalog) {
      body.append(this.message('小程序资源目录尚未就绪。', true));
      return;
    }
    body.append(this.message('正在读取 weiqi-assets 小程序资源…'));
    try {
      const result = await catalog.browse(noStore);
      if (!this.isCurrent(sequence, body)) return;
      body.replaceChildren();
      body.append(this.deps.createAction('刷新在线资源', () => {
        void this.refreshPanel(true);
      }));
      for (const failure of result.failures) {
        body.append(this.message(`资源源不可达：${failure.reason}`, true));
      }
      if (result.items.length === 0) {
        body.append(this.message(result.failures.length ? '暂时没有可显示的小程序。' : '当前资源源尚未发布小程序。'));
      }
      for (const item of result.items) body.append(this.onlineCard(item));
    } catch (error) {
      if (!this.isCurrent(sequence, body)) return;
      body.replaceChildren(this.message(`读取在线小程序失败：${this.errorText(error)}`, true));
    }
    this.applyNotice(body);
    if (noStore) body.prepend(this.message('已重新读取在线资源（忽略浏览器缓存）。'));
  }

  private onlineCard(item: MiniAppCatalogItem): HTMLElement {
    const meta = item.manifest
      ? `v${item.manifest.version} · ${item.manifest.id}`
      : item.resourceId;
    const card = this.card(item.name, item.summary, meta);
    const status = document.createElement('p');
    status.className = 'plugin-panel__reason';
    status.textContent = item.reason ?? this.stateLabel(item.state);
    card.append(status);
    const actionLabel = item.state === 'new' ? '安装'
      : item.state === 'update' ? '更新'
      : item.state === 'installed' ? '已安装'
      : item.state === 'conflict' ? 'ID 冲突'
      : item.state === 'incompatible' ? '不兼容' : '不可用';
    const button = this.deps.createAction(actionLabel, () => { void this.install(item); },
      item.state === 'new' || item.state === 'update' ? 'plugin-panel__primary' : undefined);
    button.disabled = item.state !== 'new' && item.state !== 'update';
    card.append(button);
    return card;
  }

  private async install(item: MiniAppCatalogItem): Promise<void> {
    const catalog = this.deps.getCatalog();
    if (!catalog) return;
    try {
      const result = await catalog.install(item);
      this.notice = { text: result.message, error: !result.ok };
    } catch (error) {
      this.notice = { text: `安装小程序失败：${this.errorText(error)}`, error: true };
    }
    await this.refreshPanel(this.tab === 'online');
  }

  private async uninstall(
    id: string,
    card: HTMLElement,
    body: HTMLElement,
    button: HTMLButtonElement,
  ): Promise<void> {
    const store = this.deps.getStore();
    if (!store) return;
    button.disabled = true;
    button.textContent = '卸载中…';
    try {
      await store.delete(id);
      // 不依赖 IndexedDB 删除后立即 list() 的读写时序；成功后直接移除当前卡片。
      card.remove();
      if (!body.querySelector('.plugin-panel__card')) {
        body.append(this.message('还没有小程序。可以切换到「在线小程序」安装，或在「开发」角色中让 LLM 创建。'));
      }
      this.notice = { text: `已卸载小程序 ${id}。`, error: false };
    } catch (error) {
      button.disabled = false;
      button.textContent = '卸载';
      this.notice = { text: `卸载失败：${this.errorText(error)}`, error: true };
    }
    if (body.isConnected) this.applyNotice(body);
  }

  private openApp(id: string): void {
    window.location.href = `../mini-app/index.html?id=${encodeURIComponent(id)}`;
  }

  private card(name: string, description: string, meta: string): HTMLElement {
    const card = document.createElement('article');
    card.className = 'plugin-panel__card';
    const title = document.createElement('strong');
    title.textContent = name;
    const detail = document.createElement('p');
    detail.textContent = description;
    const small = document.createElement('small');
    small.textContent = meta;
    card.append(title, detail, small);
    return card;
  }

  private message(text: string, error = false): HTMLElement {
    const node = document.createElement('p');
    node.className = 'plugin-panel__message';
    node.textContent = text;
    if (error) node.style.color = '#c23b3b';
    return node;
  }

  private stateLabel(state: MiniAppCatalogItem['state']): string {
    const labels: Record<MiniAppCatalogItem['state'], string> = {
      new: '尚未安装',
      update: '有可用更新',
      installed: '已安装，当前版本一致',
      conflict: '本地已有同 ID、但来源不同的小程序',
      incompatible: '资源不符合宿主小程序契约',
      unavailable: '资源暂时不可用',
    };
    return labels[state];
  }

  private isCurrent(sequence: number, body: HTMLElement): boolean {
    return sequence === this.sequence
      && body.isConnected
      && document.getElementById('miniAppPanelBody') === body;
  }

  private applyNotice(body: HTMLElement): void {
    const notice = this.notice;
    this.notice = undefined;
    if (!notice) return;
    const node = this.message(notice.text, notice.error);
    body.prepend(node);
  }

  private errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
