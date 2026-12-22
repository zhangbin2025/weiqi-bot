import type { MiniAppStore } from '@application/mini-app/MiniAppStore';
import type {
  MiniAppCatalogItem, MiniAppCatalogService,
} from '@services/mini-app-catalog/MiniAppCatalogService';
import type { WebDialog } from '../../../components/Dialog';
import { WebFileExporter } from '../../../../../../infrastructure/utils/export/WebFileExporter';
import { exportMiniAppBackup, importMiniAppBackup } from '../../mini-app/MiniAppBackup';
import {
  CATEGORY_ALL, miniAppCategory, type CategoryFilter, type ExtensionCategory,
} from './ChatPageUtils';
import {
  applyCategoryFilter, appendCategoryBadge, buildCategoryBar, createPanelMessage,
} from './ExtensionPanelUi';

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
  private categoryFilter: CategoryFilter = CATEGORY_ALL;
  private sequence = 0;
  private notice: { text: string; error: boolean } | undefined;
  private focusAppId: string | undefined;
  private readonly fileExporter = new WebFileExporter();

  constructor(private readonly deps: ChatMiniAppControllerDeps) {}

  async showPanel(tab: 'local' | 'online' = 'local', focusAppId?: string): Promise<void> {
    this.deps.closeMenu();
    this.tab = tab;
    this.focusAppId = focusAppId;
    this.categoryFilter = CATEGORY_ALL;
    void this.deps.dialog.show({
      type: 'custom',
      title: '小程序管理',
      content:
        '<div class="plugin-panel" id="miniAppPanelRoot">'
        + '<div class="plugin-panel__tabs" id="miniAppPanelTabs">'
        + '<button type="button" class="plugin-panel__tab" data-tab="local">我的小程序</button>'
        + '<button type="button" class="plugin-panel__tab" data-tab="online">在线小程序</button>'
        + '</div>'
        + '<div class="plugin-panel__categories" id="miniAppPanelCategories"></div>'
        + '<div class="plugin-panel__body" id="miniAppPanelBody"></div>'
        + '</div>',
      buttons: [{ id: 'close', text: '关闭' }],
    });
    const panelRoot = document.getElementById('miniAppPanelRoot');
    const buttonContainer = document.querySelector('.web-dialog__buttons');
    const importInput = document.createElement('input');
    importInput.type = 'file';
    importInput.accept = '.json,application/json';
    importInput.hidden = true;
    importInput.addEventListener('change', () => {
      const file = importInput.files?.[0];
      importInput.value = '';
      if (file) void this.importBackup(file);
    });
    panelRoot?.append(importInput);
    const importButton = document.createElement('button');
    importButton.type = 'button';
    importButton.className = 'web-dialog__btn';
    importButton.textContent = '导入';
    importButton.style.cssText = 'padding: 12px 24px; min-width: 100px; border: none; border-radius: 8px; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; font-size: 16px; cursor: pointer; white-space: nowrap; display: inline-flex; align-items: center; justify-content: center;';
    importButton.addEventListener('click', () => importInput.click());
    buttonContainer?.append(importButton);
    const updateImportVisibility = (): void => {
      importButton.hidden = this.tab !== 'local';
    };
    updateImportVisibility();
    document.getElementById('miniAppPanelTabs')
      ?.querySelectorAll<HTMLButtonElement>('.plugin-panel__tab[data-tab]')
      .forEach((button) => {
        button.addEventListener('click', () => {
          const tab = button.dataset['tab'];
          if (tab === 'local' || tab === 'online') {
            this.tab = tab;
            updateImportVisibility();
            void this.refreshPanel();
          }
        });
      });
    await this.refreshPanel();
  }

  async refreshPanel(noStore = false): Promise<void> {
    const sequence = ++this.sequence;
    const root = document.getElementById('miniAppPanelRoot');
    const body = document.getElementById('miniAppPanelBody');
    const bar = document.getElementById('miniAppPanelCategories');
    if (!root || !body) return;
    root.querySelectorAll<HTMLButtonElement>('.plugin-panel__tab[data-tab]')
      .forEach((button) => button.classList.toggle('plugin-panel__tab--active', button.dataset['tab'] === this.tab));
    if (bar) this.renderCategoryBar(bar, []);
    if (this.tab === 'online') await this.showOnline(body, sequence, noStore);
    else await this.showLocal(body, sequence);
  }

  private async showLocal(body: HTMLElement, sequence: number): Promise<void> {
    body.replaceChildren();
    const store = this.deps.getStore();
    if (!store) {
      body.append(createPanelMessage('小程序存储尚未就绪。'));
      return;
    }
    try {
      const apps = await store.list();
      if (!this.isCurrent(sequence, body)) return;
      if (apps.length === 0) {
        body.append(createPanelMessage('还没有小程序。可以切换到「在线小程序」安装，或在「开发」角色中让 LLM 创建。'));
        this.applyNotice(body);
        return;
      }
      const present: ExtensionCategory[] = [];
      for (const app of apps) {
        const category = miniAppCategory(app.category);
        present.push(category);
        const card = this.card(app.name, app.description, `v${app.version} · ${app.id}`, category);
        card.dataset['category'] = category;
        card.dataset['miniAppId'] = app.id;
        const actions = document.createElement('div');
        actions.className = 'plugin-panel__actions';
        const uninstallButton = this.deps.createAction('卸载', () => {
          void this.uninstall(app.id, card, body, uninstallButton);
        });
        actions.append(
          this.deps.createAction('打开', () => this.openApp(app.id), 'plugin-panel__primary'),
          this.deps.createAction('导出', () => { void this.exportBackup(app.id); }),
          uninstallButton,
        );
        card.append(actions);
        body.append(card);
      }
      const bar = document.getElementById('miniAppPanelCategories');
      if (bar) this.renderCategoryBar(bar, present);
      applyCategoryFilter(body, this.categoryFilter);
      this.focusReturnedApp(body);
    } catch (error) {
      body.append(createPanelMessage(`读取本地小程序失败：${this.errorText(error)}`));
    }
    this.applyNotice(body);
  }

  private async showOnline(body: HTMLElement, sequence: number, noStore: boolean): Promise<void> {
    body.replaceChildren();
    const catalog = this.deps.getCatalog();
    if (!catalog) {
      body.append(createPanelMessage('小程序资源目录尚未就绪。'));
      return;
    }
    body.append(createPanelMessage('正在读取 weiqi-assets 小程序资源…'));
    try {
      const [result, source] = await Promise.all([
        catalog.browse(noStore), catalog.currentSource(),
      ]);
      if (!this.isCurrent(sequence, body)) return;
      body.replaceChildren();
      const sourceBar = document.createElement('div');
      sourceBar.className = 'plugin-panel__sources';
      const sourceHead = document.createElement('div');
      sourceHead.className = 'plugin-panel__sources-head';
      const sourceInfo = document.createElement('span');
      sourceInfo.className = 'plugin-panel__source-current';
      sourceInfo.textContent = source.official ? `官方 · ${source.url}` : source.url;
      const refreshButton = this.deps.createAction('刷新', () => {
        void this.refreshOnline(sourceHead);
      });
      refreshButton.title = '忽略浏览器缓存，重新读取在线小程序目录';
      sourceHead.append(sourceInfo, refreshButton);
      sourceBar.append(sourceHead);
      body.append(sourceBar);
      for (const failure of result.failures) {
        body.append(createPanelMessage(`资源源不可达：${failure.reason}`));
      }
      if (result.items.length === 0) {
        body.append(createPanelMessage(result.failures.length ? '暂时没有可显示的小程序。' : '当前资源源尚未发布小程序。'));
      }
      const present: ExtensionCategory[] = [];
      for (const item of result.items) {
        const category = miniAppCategory(item.category);
        present.push(category);
        const card = this.onlineCard(item, category);
        card.dataset['category'] = category;
        body.append(card);
      }
      const bar = document.getElementById('miniAppPanelCategories');
      if (bar) this.renderCategoryBar(bar, present);
      applyCategoryFilter(body, this.categoryFilter);
      this.focusReturnedApp(body);
    } catch (error) {
      if (!this.isCurrent(sequence, body)) return;
      body.replaceChildren(createPanelMessage(`读取在线小程序失败：${this.errorText(error)}`));
    }
    this.applyNotice(body);
  }

  private async refreshOnline(sourceHead?: HTMLElement): Promise<void> {
    const button = sourceHead?.querySelector<HTMLButtonElement>('button');
    if (button?.disabled) return;
    if (button) {
      button.disabled = true;
      button.textContent = '刷新中…';
    }
    try {
      await this.refreshPanel(true);
    } finally {
      if (button?.isConnected) {
        button.disabled = false;
        button.textContent = '刷新';
      }
    }
  }

  private onlineCard(item: MiniAppCatalogItem, category: ExtensionCategory): HTMLElement {
    const meta = item.manifest
      ? `v${item.manifest.version} · ${item.manifest.id}`
      : item.resourceId;
    const card = this.card(item.name, item.summary, meta, category);
    if (item.manifest) card.dataset['miniAppId'] = item.manifest.id;
    const status = document.createElement('p');
    status.className = 'plugin-panel__reason';
    status.textContent = item.reason ?? this.stateLabel(item.state);
    card.append(status);
    const actionLabel = item.state === 'new' ? '安装'
      : item.state === 'update' ? '更新'
      : item.state === 'installed' ? '已安装'
      : item.state === 'conflict' ? 'ID 冲突'
      : item.state === 'incompatible' ? '不兼容' : '不可用';
    const actions = document.createElement('div');
    actions.className = 'plugin-panel__actions';
    const button = this.deps.createAction(actionLabel, () => { void this.install(item, button); },
      item.state === 'new' || item.state === 'update' ? 'plugin-panel__primary' : undefined);
    button.disabled = item.state !== 'new' && item.state !== 'update';
    actions.append(button);
    if (item.state === 'installed' && item.manifest) {
      actions.append(this.deps.createAction('打开', () => this.openApp(item.manifest!.id), 'plugin-panel__primary'));
    }
    card.append(actions);
    return card;
  }

  private async install(item: MiniAppCatalogItem, button: HTMLButtonElement): Promise<void> {
    const catalog = this.deps.getCatalog();
    if (!catalog || button.disabled) return;
    const actionLabel = item.state === 'update' ? '更新' : '安装';
    this.ensureInstallSpinnerStyle();
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    const spinner = document.createElement('span');
    spinner.className = 'plugin-panel__install-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.textContent = actionLabel === '更新' ? '更新中…' : '安装中…';
    button.replaceChildren(spinner, label);
    try {
      const result = await catalog.install(item);
      this.notice = { text: result.message, error: !result.ok };
      if (result.ok && result.bundle) {
        // 安装写入已完成：用 store 返回的权威结果就地更新卡片，
        // 不再立刻重新请求在线目录，避免旧请求/缓存结果短暂覆盖为「有可用更新」。
        item.manifest = result.bundle.manifest;
        item.state = 'installed';
        delete item.reason;
        const body = document.getElementById('miniAppPanelBody');
        const card = body?.querySelector<HTMLElement>(
          `.plugin-panel__card[data-mini-app-id="${CSS.escape(result.bundle.manifest.id)}"]`,
        );
        if (card) card.replaceWith(this.onlineCard(item, miniAppCategory(item.category)));
        if (body) this.applyNotice(body);
        return;
      }
      await this.refreshPanel();
    } catch (error) {
      this.notice = { text: `安装小程序失败：${this.errorText(error)}`, error: true };
      await this.refreshPanel();
    } finally {
      if (button.isConnected && button.getAttribute('aria-busy') === 'true') {
        button.disabled = false;
        button.removeAttribute('aria-busy');
        button.textContent = actionLabel;
      }
    }
  }

  private ensureInstallSpinnerStyle(): void {
    if (document.getElementById('mini-app-install-spinner-style')) return;
    const style = document.createElement('style');
    style.id = 'mini-app-install-spinner-style';
    style.textContent = '@keyframes mini-app-install-spin{to{transform:rotate(360deg)}}'
      + '.plugin-panel__install-spinner{display:inline-block;width:13px;height:13px;flex:none;'
      + 'border:2px solid currentColor;border-right-color:transparent;border-radius:50%;'
      + 'animation:mini-app-install-spin .7s linear infinite;vertical-align:-2px;margin-right:7px}';
    document.head.append(style);
  }

  private async exportBackup(id: string): Promise<void> {
    try {
      const store = this.deps.getStore();
      if (!store) throw new Error('小程序存储尚未就绪');
      await exportMiniAppBackup(store, this.fileExporter, id);
      this.notice = { text: '小程序备份已导出。', error: false };
    } catch (error) {
      this.notice = { text: `导出备份失败：${this.errorText(error)}`, error: true };
    }
    const body = document.getElementById('miniAppPanelBody');
    if (body) this.applyNotice(body);
  }

  private async importBackup(file: File): Promise<void> {
    try {
      const store = this.deps.getStore();
      if (!store) throw new Error('小程序存储尚未就绪');
      const id = await importMiniAppBackup(store, file, (name, appId) =>
        window.confirm(`本机已存在「${name}」（${appId}）。恢复备份会替换它的工程、运行数据和录音，是否继续？`),
      );
      this.notice = { text: `已恢复小程序：${id}`, error: false };
      await this.refreshPanel();
    } catch (error) {
      this.notice = { text: `导入备份失败：${this.errorText(error)}`, error: true };
      const body = document.getElementById('miniAppPanelBody');
      if (body) this.applyNotice(body);
    }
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
      card.remove();
      if (!body.querySelector('.plugin-panel__card')) {
        body.append(createPanelMessage('还没有小程序。可以切换到「在线小程序」安装，或在「开发」角色中让 LLM 创建。'));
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
    // 将返回意图写入当前 Chat 历史项；从独立运行页按浏览器返回时恢复管理弹层。
    const returnUrl = new URL(window.location.href);
    returnUrl.searchParams.set('panel', 'mini-apps');
    returnUrl.searchParams.set('mini-app-tab', this.tab);
    returnUrl.searchParams.set('mini-app-id', id);
    window.history.replaceState(window.history.state, '', returnUrl.href);
    window.location.href = `../mini-app/index.html?id=${encodeURIComponent(id)}`;
  }

  private focusReturnedApp(body: HTMLElement): void {
    const id = this.focusAppId;
    this.focusAppId = undefined;
    if (!id) return;
    const card = Array.from(body.querySelectorAll<HTMLElement>('.plugin-panel__card'))
      .find((item) => item.dataset['miniAppId'] === id);
    if (!card) return;

    this.ensureReturnFocusStyle();
    card.classList.add('plugin-panel__card--return-focus');
    card.tabIndex = -1;
    card.focus({ preventScroll: true });
    if (typeof card.scrollIntoView === 'function') {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  private ensureReturnFocusStyle(): void {
    if (document.getElementById('mini-app-return-focus-style')) return;
    const style = document.createElement('style');
    style.id = 'mini-app-return-focus-style';
    style.textContent = '.plugin-panel__card--return-focus{outline:2px solid var(--accent-color,#4b83d1);'
      + 'outline-offset:2px;animation:mini-app-return-focus 2.8s ease-out forwards}'
      + '@keyframes mini-app-return-focus{0%,35%{background:rgba(75,131,209,.14)}'
      + '100%{background:transparent;outline-color:transparent}}';
    document.head.append(style);
  }

  private card(name: string, description: string, meta: string, category: ExtensionCategory): HTMLElement {
    const card = document.createElement('article');
    card.className = 'plugin-panel__card';
    const head = document.createElement('div');
    head.className = 'plugin-panel__head';
    const title = document.createElement('span');
    title.className = 'plugin-panel__name';
    title.textContent = name;
    appendCategoryBadge(head, category);
    head.prepend(title);
    const detail = document.createElement('p');
    detail.textContent = description;
    const small = document.createElement('small');
    small.textContent = meta;
    card.append(head, detail, small);
    return card;
  }

  private renderCategoryBar(bar: HTMLElement, present: readonly ExtensionCategory[]): void {
    buildCategoryBar(bar, present, this.categoryFilter, (next) => this.selectCategory(next), this.deps.createAction);
  }

  private selectCategory(next: CategoryFilter): void {
    this.categoryFilter = next;
    const body = document.getElementById('miniAppPanelBody');
    const bar = document.getElementById('miniAppPanelCategories');
    if (!body) return;
    const present: ExtensionCategory[] = [];
    body.querySelectorAll<HTMLElement>('.plugin-panel__card').forEach((card) => {
      const category = card.dataset['category'] as ExtensionCategory | undefined;
      if (category && !present.includes(category)) present.push(category);
      card.hidden = false;
    });
    if (bar) this.renderCategoryBar(bar, present);
    applyCategoryFilter(body, next);
  }

  private message(text: string, error = false): HTMLElement {
    const node = createPanelMessage(text);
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
    return sequence === this.sequence && body.isConnected
      && document.getElementById('miniAppPanelBody') === body;
  }

  private applyNotice(body: HTMLElement): void {
    const notice = this.notice;
    this.notice = undefined;
    if (!notice) return;
    // 操作提示只保留最新一条，避免连续安装/更新时在列表顶部不断堆积。
    body.querySelectorAll('.plugin-panel__notice').forEach((item) => item.remove());
    const node = this.message(notice.text, notice.error);
    node.classList.add('plugin-panel__notice');
    body.prepend(node);
  }

  private errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
