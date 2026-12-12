import type { WebDialog } from '../../../components/Dialog';
import type { PluginSystem } from '../../../../../../application/plugin/PluginSystem';
import type { PluginArtifact } from '../../../../../../domain/plugin/types';
import type { PluginCatalogService } from '../../../../../../services/plugin-catalog/PluginCatalogService';
import type {
  CatalogBrowseResult, CatalogSource,
} from '../../../../../../services/plugin-catalog/PluginCatalogTypes';
import {
  CATEGORY_ALL, pluginCategory, type CategoryFilter, type ExtensionCategory,
} from './ChatPageUtils';
import { buildCatalogCard, buildPluginCard } from './PluginPanelCardBuilder';
import {
  applyCategoryFilter, buildCategoryBar, createPanelMessage, showPanelError,
} from './ExtensionPanelUi';

type PanelFocus = { key: string; enableHint?: boolean; reveal?: boolean };

export interface ChatPluginControllerDeps {
  dialog: WebDialog;
  toggleMenu(force?: boolean): void;
  getPlugin(): PluginSystem | undefined;
  getCatalog(): PluginCatalogService | undefined;
  createAction(label: string, onClick: () => void, extraClass?: string): HTMLButtonElement;
  copyText(text: string, button: HTMLButtonElement): Promise<void>;
  formatTime(timestamp: number): string;
  renameRow(
    actions: HTMLElement,
    currentId: string,
    onSave: (newId: string) => Promise<void>,
    onError: (message: string) => void,
    onCancel: () => void,
  ): void;
  refreshOperatorRegistry(): Promise<void>;
  refreshBuiltinPanel(body: HTMLElement, sequence: number): Promise<void>;
}

export class ChatPluginController {
  private tab: 'local' | 'online' | 'builtin' = 'local';
  private categoryFilter: CategoryFilter = CATEGORY_ALL;
  private flash: { text: string; error: boolean } | undefined;
  private focus: PanelFocus | undefined;
  private refreshSequence = 0;

  constructor(private readonly deps: ChatPluginControllerDeps) {}

  async showPanel(): Promise<void> {
    this.deps.toggleMenu(false);
    this.focus = undefined;
    this.categoryFilter = CATEGORY_ALL;
    void this.deps.dialog.show({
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
    document.getElementById('pluginPanelTabs')
      ?.querySelectorAll<HTMLButtonElement>('.plugin-panel__tab')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const tab = btn.dataset['tab'];
          if (tab === 'local' || tab === 'online' || tab === 'builtin') {
            this.tab = tab;
            void this.refreshPanel();
          }
        });
      });
    await this.refreshPanel();
  }

  async refreshPanel(noStore = false): Promise<void> {
    const seq = ++this.refreshSequence;
    const root = document.getElementById('pluginPanelRoot');
    const body = document.getElementById('pluginPanelBody');
    const bar = document.getElementById('pluginPanelCategories');
    if (!root || !body) return;
    if (bar) {
      bar.hidden = this.tab === 'builtin';
      this.renderCategoryBar(bar, []);
    }
    root.querySelectorAll<HTMLButtonElement>('.plugin-panel__tab').forEach((btn) => {
      btn.classList.toggle('plugin-panel__tab--active', btn.dataset['tab'] === this.tab);
    });
    if (this.tab === 'online') {
      await this.refreshOnlinePanel(body, seq, noStore);
      return;
    }
    if (this.tab === 'builtin') {
      await this.deps.refreshBuiltinPanel(body, seq);
      return;
    }

    body.replaceChildren();
    const plugin = this.deps.getPlugin();
    if (!plugin) {
      body.appendChild(createPanelMessage('插件系统未就绪（当前只能自由聊天）。'));
      this.applyFlash(body);
      return;
    }
    let artifacts: PluginArtifact[];
    try {
      artifacts = await plugin.artifacts.list();
    } catch (error) {
      if (!this.isCurrentPanel(seq, root, body)) return;
      body.appendChild(createPanelMessage(
        `读取插件失败：${error instanceof Error ? error.message : String(error)}`,
      ));
      this.applyFlash(body);
      return;
    }
    if (!this.isCurrentPanel(seq, root, body)) return;
    if (artifacts.length === 0) {
      body.appendChild(createPanelMessage(
        '当前没有插件。切到「在线插件」标签可浏览并安装远程插件；或切到「插件开发」角色让智能体编写。',
      ));
      this.applyFlash(body);
      return;
    }

    const present: ExtensionCategory[] = [];
    for (const artifact of artifacts) {
      const card = buildPluginCard(artifact, plugin, this.cardDeps());
      const category = pluginCategory(artifact.pointId, artifact.category);
      card.dataset['category'] = category;
      card.dataset['panelKey'] = `local:${artifact.id}`;
      present.push(category);
      body.appendChild(card);
    }
    if (bar) this.renderCategoryBar(bar, present);
    applyCategoryFilter(body, this.categoryFilter);
    this.applyFlash(body);
  }

  private async refreshOnlinePanel(body: HTMLElement, seq: number, noStore: boolean): Promise<void> {
    body.replaceChildren();
    const catalog = this.deps.getCatalog();
    if (!catalog) {
      body.appendChild(createPanelMessage('插件系统未就绪，在线插件不可用。'));
      this.applyFlash(body);
      return;
    }
    body.appendChild(createPanelMessage('正在读取插件源…'));
    let result: CatalogBrowseResult;
    let source: CatalogSource;
    try {
      [result, source] = await Promise.all([catalog.browse(noStore), catalog.currentSource()]);
    } catch (error) {
      if (!this.isCurrentPanel(seq, document.getElementById('pluginPanelRoot'), body)) return;
      body.replaceChildren();
      body.appendChild(createPanelMessage(
        `读取插件源失败：${error instanceof Error ? error.message : String(error)}`,
      ));
      this.applyFlash(body);
      return;
    }
    if (!this.isCurrentPanel(seq, document.getElementById('pluginPanelRoot'), body)) return;

    body.replaceChildren();
    for (const failure of result.failures) {
      const tip = createPanelMessage(`源不可达：${failure.reason}`);
      tip.style.color = '#c23b3b';
      body.appendChild(tip);
    }
    body.appendChild(this.buildSourceManager(catalog, source));

    // 插件管理里只显示插件：type: tool 是声明镜像（执行器由宿主内置）。
    const plugins = result.entries.filter((entry) => entry.kind === 'plugin');
    if (plugins.length === 0) {
      body.appendChild(createPanelMessage(
        result.failures.length > 0 ? '暂时没有可显示的插件。' : '当前源里没有插件。',
      ));
    } else {
      const present: ExtensionCategory[] = [];
      for (const entry of plugins) {
        const card = buildCatalogCard(entry, catalog, this.cardDeps());
        const category = pluginCategory(entry.pointId, entry.category);
        card.dataset['category'] = category;
        card.dataset['panelKey'] = `online:${entry.resourceId}`;
        present.push(category);
        body.appendChild(card);
      }
      const bar = document.getElementById('pluginPanelCategories');
      if (bar) this.renderCategoryBar(bar, present);
      applyCategoryFilter(body, this.categoryFilter);
    }
    this.applyFlash(body);
    if (noStore) body.prepend(createPanelMessage('已重新读取在线源（忽略浏览器缓存）'));
  }

  private buildSourceManager(catalog: PluginCatalogService, source: CatalogSource): HTMLElement {
    const box = document.createElement('div');
    box.className = 'plugin-panel__sources';
    const head = document.createElement('div');
    head.className = 'plugin-panel__sources-head';
    const info = document.createElement('span');
    info.className = 'plugin-panel__source-current';
    info.textContent = source.official ? `官方 · ${source.url}` : source.url;
    const config = document.createElement('div');
    config.className = 'plugin-panel__source-config';
    config.hidden = true;
    const input = document.createElement('input');
    input.type = 'url';
    input.value = source.url;
    input.className = 'plugin-panel__source-input';

    const editBtn = this.deps.createAction('修改', () => {
      config.hidden = !config.hidden;
      editBtn.textContent = config.hidden ? '修改' : '收起';
      if (!config.hidden) input.focus();
    }, 'plugin-panel__primary');
    const refreshBtn = this.deps.createAction('刷新', () => { void this.refreshPanel(true); });
    refreshBtn.title = '忽略浏览器缓存，重新读取在线源';
    head.append(info, editBtn, refreshBtn);
    box.appendChild(head);

    const row = document.createElement('div');
    row.className = 'plugin-panel__source-add';
    const saveBtn = this.deps.createAction('保存', () => {
      const raw = input.value.trim();
      if (!raw) return;
      void (async () => {
        try {
          await catalog.setSource(raw);
          this.setFlash({ text: '插件源已更新', error: false });
          await this.refreshPanel();
        } catch (error) {
          this.showError(`保存失败：${error instanceof Error ? error.message : String(error)}`);
        }
      })();
    }, 'plugin-panel__primary');
    row.append(input, saveBtn);
    config.appendChild(row);

    if (!source.official) {
      config.appendChild(this.deps.createAction('恢复官方默认源', () => {
        void (async () => {
          try {
            await catalog.resetSource();
            this.setFlash({ text: '已恢复官方默认源', error: false });
            await this.refreshPanel();
          } catch (error) {
            this.showError(`恢复失败：${error instanceof Error ? error.message : String(error)}`);
          }
        })();
      }));
    }
    const hint = document.createElement('div');
    hint.className = 'plugin-panel__sources-hint';
    hint.textContent = '自定义源内容未经官方审核，安装前可查看源码；官方源由仓库 git 权限发布。';
    config.appendChild(hint);
    box.appendChild(config);
    return box;
  }

  private cardDeps() {
    return {
      createAction: this.deps.createAction,
      copyText: this.deps.copyText,
      formatTime: this.deps.formatTime,
      renameRow: this.deps.renameRow,
      refreshOperatorRegistry: () => this.deps.refreshOperatorRegistry(),
      refreshPluginPanel: () => this.refreshPanel(),
      setFlash: (flash: { text: string; error: boolean }) => this.setFlash(flash),
      setTab: (tab: 'local' | 'online' | 'builtin') => this.setTab(tab),
      setCategoryFilter: (category: CategoryFilter) => this.setCategoryFilter(category),
      setFocus: (focus: PanelFocus) => this.setFocus(focus),
      showError: (message: string) => this.showError(message),
    };
  }

  private renderCategoryBar(
    bar: HTMLElement,
    present: readonly ExtensionCategory[],
  ): void {
    buildCategoryBar(
      bar, present, this.categoryFilter,
      (next) => this.selectCategory(next),
      this.deps.createAction,
    );
  }

  selectCategory(next: CategoryFilter): void {
    this.categoryFilter = next;
    const body = document.getElementById('pluginPanelBody');
    const bar = document.getElementById('pluginPanelCategories');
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

  setTab(tab: 'local' | 'online' | 'builtin'): void {
    this.tab = tab;
  }

  setCategoryFilter(category: CategoryFilter): void {
    this.categoryFilter = category;
  }

  setFlash(flash: { text: string; error: boolean }): void {
    this.flash = flash;
  }

  setFocus(focus: PanelFocus): void {
    this.focus = focus;
  }

  showError(message: string): void {
    showPanelError('pluginPanelBody', 'pluginPanelRoot', message);
  }

  isCurrentSequence(sequence: number): boolean {
    return sequence === this.refreshSequence;
  }

  private isCurrentPanel(
    sequence: number,
    root: HTMLElement | null,
    body: HTMLElement,
  ): boolean {
    return this.isCurrentSequence(sequence)
      && root !== null
      && root.isConnected
      && document.getElementById('pluginPanelBody') === body;
  }

  private applyFlash(body: HTMLElement): void {
    const flash = this.flash;
    this.flash = undefined;
    if (flash !== undefined) {
      const tip = createPanelMessage(flash.text);
      if (flash.error) tip.style.color = '#c23b3b';
      body.prepend(tip);
    }
    const focus = this.focus;
    this.focus = undefined;
    if (focus !== undefined) this.applyFocus(body, focus);
  }

  private applyFocus(body: HTMLElement, focus: PanelFocus): void {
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
    if (!target) return;
    if (focus.reveal === true) target.hidden = false;
    target.classList.add('plugin-panel__card--focus');
    if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'center' });
  }
}
