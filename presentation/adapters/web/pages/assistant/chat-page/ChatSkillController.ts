import type { WebDialog } from '../../../components/Dialog';
import type { SkillPrimitive, SkillRecipe } from '../../../../../../application/skill/SkillTypes';
import type { UserSkillEntry } from '../../../../../../application/skill/dev/UserSkillStore';
import type {
  SkillCatalogBrowseResult, SkillCatalogService, SkillBrowseItem,
} from '../../../../../../services/skill-catalog/SkillCatalogService';
import type { SkillSource } from '../../../../../../services/skill-catalog/SkillCatalogSources';
import {
  CATEGORY_ALL, skillCategory, type CategoryFilter, type ExtensionCategory,
} from './ChatPageUtils';
import { buildOnlineSkillCard, buildUserSkillCard } from './SkillPanelCardBuilder';
import { buildSkillSourceManager } from './SkillSourceManager';
import {
  applyCategoryFilter, buildCategoryBar, createPanelMessage, showPanelError,
} from './ExtensionPanelUi';

type PanelFocus = { key: string; reveal?: boolean };

export interface ChatSkillControllerDeps {
  dialog: WebDialog;
  toggleMenu(force?: boolean): void;
  getCatalog(): SkillCatalogService | undefined;
  getAvailablePrimitives(): ReadonlyMap<string, SkillPrimitive> | undefined;
  createAction(label: string, onClick: () => void, extraClass?: string): HTMLButtonElement;
  copyText(text: string, button: HTMLButtonElement): Promise<void>;
  renameRow(
    actions: HTMLElement,
    currentId: string,
    onSave: (newId: string) => Promise<void>,
    onError: (message: string) => void,
    onCancel: () => void,
  ): void;
  confirmInstall(recipe: SkillRecipe): Promise<{ proceed: boolean; note?: string }>;
}

export class ChatSkillController {
  private tab: 'local' | 'online' = 'local';
  private categoryFilter: CategoryFilter = CATEGORY_ALL;
  private flash: { text: string; error: boolean } | undefined;
  private focus: PanelFocus | undefined;
  private refreshSequence = 0;

  constructor(private readonly deps: ChatSkillControllerDeps) {}

  async showPanel(): Promise<void> {
    this.deps.toggleMenu(false);
    this.focus = undefined;
    // 每次打开都回到「全部」，不把上次筛选残留带进新会话。
    this.categoryFilter = CATEGORY_ALL;
    void this.deps.dialog.show({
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
            this.tab = tab;
            void this.refreshPanel();
          }
        });
      });
    await this.refreshPanel();
  }

  async refreshPanel(noStore = false): Promise<void> {
    const seq = ++this.refreshSequence;
    const root = document.getElementById('skillPanelRoot');
    const body = document.getElementById('skillPanelBody');
    const bar = document.getElementById('skillPanelCategories');
    if (!root || !body) return;
    if (bar) this.renderCategoryBar(bar, []);
    root.querySelectorAll<HTMLButtonElement>('.plugin-panel__tab').forEach((btn) => {
      btn.classList.toggle('plugin-panel__tab--active', btn.dataset['tab'] === this.tab);
    });
    if (this.tab === 'online') {
      await this.refreshOnlinePanel(body, seq, noStore);
      return;
    }

    body.replaceChildren();
    const catalog = this.deps.getCatalog();
    if (!catalog) {
      body.appendChild(createPanelMessage('技能系统未就绪。'));
      this.applyFlash(body);
      return;
    }
    let entries: UserSkillEntry[];
    try {
      entries = await catalog.userStore().list();
    } catch (error) {
      if (seq !== this.refreshSequence || !root.isConnected) return;
      body.appendChild(createPanelMessage(
        `读取本地技能失败：${error instanceof Error ? error.message : String(error)}`,
      ));
      this.applyFlash(body);
      return;
    }
    if (!this.isCurrentRefresh(seq, root, body)) return;
    if (entries.length === 0) {
      body.appendChild(createPanelMessage(
        '本地还没有技能。切到「在线技能」标签安装官方配方，或用「🧠 技能开发」角色让智能体自建。',
      ));
      this.applyFlash(body);
      return;
    }

    const present: ExtensionCategory[] = [];
    for (const entry of entries) {
      const card = buildUserSkillCard(entry, this.cardDeps(catalog));
      const category = skillCategory(entry.recipe.id, entry.recipe.category);
      card.dataset['category'] = category;
      card.dataset['panelKey'] = `local:${entry.recipe.id}`;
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
      body.appendChild(createPanelMessage('技能系统未就绪。'));
      this.applyFlash(body);
      return;
    }
    body.appendChild(createPanelMessage('正在读取技能源…'));
    let result: SkillCatalogBrowseResult;
    try {
      result = await catalog.browse(noStore);
    } catch (error) {
      if (seq !== this.refreshSequence || !body.isConnected) return;
      body.replaceChildren();
      body.appendChild(createPanelMessage(
        `读取技能源失败：${error instanceof Error ? error.message : String(error)}`,
      ));
      this.applyFlash(body);
      return;
    }
    if (!this.isCurrentRefresh(seq, document.getElementById('skillPanelRoot'), body)) return;

    body.replaceChildren();
    if (result.error !== undefined) {
      const tip = createPanelMessage(`源不可达：${result.error}`);
      tip.style.color = '#c23b3b';
      body.appendChild(tip);
    }
    body.appendChild(buildSkillSourceManager(result.source, {
      catalog,
      createAction: this.deps.createAction,
      refresh: (force) => this.refreshPanel(force),
      setFlash: (flash) => this.setFlash(flash),
      showError: (message) => this.showError(message),
    }));
    if (result.items.length === 0) {
      body.appendChild(createPanelMessage(
        result.error !== undefined ? '暂时没有可显示的配方。' : '当前源里没有技能配方。',
      ));
    } else {
      const present: ExtensionCategory[] = [];
      for (const item of result.items) {
        const card = buildOnlineSkillCard(item, result.source, this.cardDeps(catalog));
        const category = skillCategory(item.recipe.id, item.recipe.category);
        card.dataset['category'] = category;
        card.dataset['panelKey'] = `online:${item.recipe.id}`;
        present.push(category);
        body.appendChild(card);
      }
      const bar = document.getElementById('skillPanelCategories');
      if (bar) this.renderCategoryBar(bar, present);
      applyCategoryFilter(body, this.categoryFilter);
    }
    this.applyFlash(body);
    if (noStore) body.prepend(createPanelMessage('已重新读取在线源（忽略浏览器缓存）'));
  }

  private cardDeps(catalog: SkillCatalogService) {
    return {
      catalog,
      availablePrimitives: this.deps.getAvailablePrimitives(),
      createAction: this.deps.createAction,
      copyText: this.deps.copyText,
      renameRow: this.deps.renameRow,
      refresh: () => this.refreshPanel(),
      setFocus: (focus: PanelFocus) => { this.focus = focus; },
      setFlash: (flash: { text: string; error: boolean }) => this.setFlash(flash),
      showError: (message: string) => this.showError(message),
      confirmInstall: (recipe: SkillRecipe) => this.deps.confirmInstall(recipe),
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
    const body = document.getElementById('skillPanelBody');
    const bar = document.getElementById('skillPanelCategories');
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

  setFlash(flash: { text: string; error: boolean }): void {
    this.flash = flash;
  }

  showError(message: string): void {
    showPanelError('skillPanelBody', 'skillPanelRoot', message);
  }

  private isCurrentRefresh(
    seq: number,
    root: HTMLElement | null,
    body: HTMLElement,
  ): boolean {
    return seq === this.refreshSequence
      && root !== null
      && root.isConnected
      && document.getElementById('skillPanelBody') === body;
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
