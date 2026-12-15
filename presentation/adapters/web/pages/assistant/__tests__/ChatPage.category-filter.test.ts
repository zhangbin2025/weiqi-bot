/** @vitest-environment jsdom */
/**
 * 插件/技能分类规则、面板筛选与卡片行为。
 *
 * ChatPage 已将面板行为拆到 Controller / CardBuilder；
 * 测试直接覆盖这些职责模块，不再依赖 ChatPage 的旧私有方法。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  CATEGORY_ALL, normalizeCategory, pluginCategory, skillCategory, miniAppCategory,
} from '../chat-page/ChatPageUtils';
import { ChatPluginController } from '../chat-page/ChatPluginController';
import { ChatSkillController } from '../chat-page/ChatSkillController';
import { buildCategoryBar } from '../chat-page/ExtensionPanelUi';
import {
  buildCatalogCard, type PluginPanelCardBuilderDeps,
} from '../chat-page/PluginPanelCardBuilder';
import {
  buildOnlineSkillCard, buildUserSkillCard, type SkillPanelCardBuilderDeps,
} from '../chat-page/SkillPanelCardBuilder';
import type { WebDialog } from '../../../components/Dialog';
import type { CatalogEntry } from '../../../../../services/plugin-catalog/PluginCatalogTypes';
import type { PluginCatalogService } from '../../../../../services/plugin-catalog/PluginCatalogService';
import type { PluginArtifact } from '../../../../../domain/plugin/types';
import type { SkillRecipe } from '../../../../../application/skill/SkillTypes';
import type {
  SkillBrowseItem, SkillCatalogBrowseResult, SkillCatalogService,
} from '../../../../../services/skill-catalog/SkillCatalogService';
import type { SkillSource } from '../../../../../services/skill-catalog/SkillCatalogSources';
import type { UserSkillEntry } from '../../../../../application/skill/dev/UserSkillStore';

function createAction(label: string, onClick: () => void, extraClass?: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  if (extraClass) button.className = extraClass;
  button.addEventListener('click', onClick);
  return button;
}

function dialog(): WebDialog {
  return {
    show: vi.fn(async (options: { content?: string }) => {
      document.body.innerHTML = options.content ?? '';
    }),
  } as unknown as WebDialog;
}

function pluginDom(): void {
  document.body.innerHTML = '<div class="plugin-panel" id="pluginPanelRoot">'
    + '<div id="pluginPanelTabs"></div><div class="plugin-panel__categories" id="pluginPanelCategories"></div>'
    + '<div id="pluginPanelBody"></div></div>';
}

function cards(bodyId: string): HTMLElement[] {
  return Array.from(document.getElementById(bodyId)!.querySelectorAll<HTMLElement>('.plugin-panel__card'));
}

function categoryButtons(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('.plugin-panel__categories button'));
}

function clickCategory(label: string): void {
  const button = categoryButtons().find((item) => item.textContent === label);
  if (!button) throw new Error(`找不到分类按钮「${label}」`);
  button.click();
}

function recipe(id: string, category?: string): SkillRecipe {
  return {
    schemaVersion: 1, id, version: 1, name: id, summary: `配方 ${id}`,
    primitives: [], prompt: '指令', ...(category !== undefined ? { category } : {}),
  } as SkillRecipe;
}

function artifact(id: string, pointId: string, category?: string): PluginArtifact {
  return {
    id, pointId, name: `插件 ${id}`, version: 1, enabled: false,
    intent: '演示', code: 'function rank(){}', updatedAt: 0,
    ...(category !== undefined ? { category } : {}),
  } as unknown as PluginArtifact;
}

function catalogEntry(id: string, pointId: string, category?: string): CatalogEntry {
  return {
    registryUrl: 'https://example.com/registry.json', official: true,
    resourceId: id, kind: 'plugin', name: `在线 ${id}`, summary: '摘要',
    state: 'new', intent: '演示', ...(category !== undefined ? { category } : {}),
    pointId,
  } as CatalogEntry;
}

const skillSource: SkillSource = { url: 'https://example.com/skills.json', official: true };

function pluginCardDeps(overrides: Partial<PluginPanelCardBuilderDeps> = {}): PluginPanelCardBuilderDeps {
  return {
    createAction, copyText: vi.fn(async () => {}), formatTime: String,
    renameRow: vi.fn(), refreshOperatorRegistry: vi.fn(async () => {}),
    refreshPluginPanel: vi.fn(async () => {}), setFlash: vi.fn(),
    setTab: vi.fn(), setCategoryFilter: vi.fn(), setFocus: vi.fn(), showError: vi.fn(),
    ...overrides,
  };
}

function skillCardDeps(
  catalog: SkillCatalogService,
  overrides: Partial<SkillPanelCardBuilderDeps> = {},
): SkillPanelCardBuilderDeps {
  return {
    catalog, availablePrimitives: undefined, createAction, copyText: vi.fn(async () => {}),
    renameRow: vi.fn(), refresh: vi.fn(async () => {}), setFocus: vi.fn(),
    setFlash: vi.fn(), showError: vi.fn(),
    confirmInstall: vi.fn(async () => ({ proceed: true })),
    ...overrides,
  };
}

describe('分类推导：来源清楚、可复算', () => {
  it('插件按 pointId 推导已注册扩展点', () => {
    expect(pluginCategory('ranking')).toBe('排名');
    expect(pluginCategory('workflow-operator')).toBe('算子');
    expect(pluginCategory('prompt')).toBe('提示词');
    expect(pluginCategory('something-new')).toBe('未分类');
    expect(pluginCategory(undefined)).toBe('未分类');
  });

  it('技能按 id 第一段命名空间推导', () => {
    expect(skillCategory('puzzle.tsumego')).toBe('围棋');
    expect(skillCategory('play.start')).toBe('围棋');
    expect(skillCategory('stock.quote')).toBe('财经');
    expect(skillCategory('tavily.search')).toBe('搜索');
    expect(skillCategory('weather.wttr')).toBe('生活');
    expect(skillCategory('admin.example')).toBe('开发');
    expect(skillCategory('mine.custom')).toBe('未分类');
  });

  it('显式 category 开放透传；缺失或空值才回退到稳定字段推导', () => {
    expect(pluginCategory('ranking', '财经')).toBe('财经');
    expect(skillCategory('admin.example', '围棋')).toBe('围棋');
    expect(pluginCategory('ranking', '火星')).toBe('火星');
    expect(skillCategory('puzzle.tsumego', '教育')).toBe('教育');
    expect(miniAppCategory('教育')).toBe('教育');
    expect(miniAppCategory(' 自定义分类 ')).toBe('自定义分类');
    expect(pluginCategory('ranking', '   ')).toBe('排名');
    expect(skillCategory('puzzle.tsumego', '')).toBe('围棋');
    expect(normalizeCategory(' 围棋 ')).toBe('围棋');
    expect(normalizeCategory('火星')).toBe('火星');
    expect(normalizeCategory(42)).toBeUndefined();
    expect(normalizeCategory(undefined)).toBeUndefined();
  });
});

describe('开放分类筛选栏', () => {
  it('按当前资源动态展示任意分类并去重', () => {
    const container = document.createElement('div');
    buildCategoryBar(container, ['教育', '自定义分类', '教育'], CATEGORY_ALL, vi.fn(), createAction);
    expect(Array.from(container.querySelectorAll('button')).map((button) => button.textContent))
      .toEqual(['全部', '教育', '自定义分类']);
  });
});

describe('插件 Controller：本地与在线分类筛选', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('本地插件卡片显示分类；筛选只改可见性，不重新 list', async () => {
    const list = vi.fn(async () => [artifact('a1', 'ranking'), artifact('a2', 'workflow-operator')]);
    const plugin = { artifacts: { list } };
    const controller = new ChatPluginController({
      dialog: dialog(), toggleMenu: vi.fn(), getPlugin: () => plugin as never,
      getCatalog: () => undefined, createAction, copyText: vi.fn(async () => {}),
      formatTime: String, renameRow: vi.fn(), refreshOperatorRegistry: vi.fn(async () => {}),
      refreshBuiltinPanel: vi.fn(async () => {}),
    });
    pluginDom();
    await controller.refreshPanel();

    const listCards = cards('pluginPanelBody');
    expect(listCards.map((card) => card.dataset['category'])).toEqual(['排名', '算子']);
    expect(listCards[0]!.querySelector('.plugin-panel__category-tag')?.textContent).toBe('排名');
    expect(categoryButtons().map((button) => button.textContent)).toEqual(['全部', '排名', '算子']);

    clickCategory('排名');
    expect(listCards[0]!.hidden).toBe(false);
    expect(listCards[1]!.hidden).toBe(true);
    expect(list).toHaveBeenCalledTimes(1);
    clickCategory('全部');
    expect(listCards.every((card) => !card.hidden)).toBe(true);
  });

  it('在线插件分类筛选不重新 browse，且不隐藏源管理器', async () => {
    const browse = vi.fn(async () => ({
      entries: [
        catalogEntry('ranking.total-score', 'ranking', '排名'),
        catalogEntry('workflow-operator.calc', 'workflow-operator', '算子'),
      ], failures: [],
    }));
    const catalog = {
      browse, currentSource: vi.fn(async () => ({ url: 'https://example.com/registry.json', official: true })),
    };
    const controller = new ChatPluginController({
      dialog: dialog(), toggleMenu: vi.fn(), getPlugin: () => undefined,
      getCatalog: () => catalog as unknown as PluginCatalogService,
      createAction, copyText: vi.fn(async () => {}), formatTime: String,
      renameRow: vi.fn(), refreshOperatorRegistry: vi.fn(async () => {}),
      refreshBuiltinPanel: vi.fn(async () => {}),
    });
    pluginDom();
    controller.setTab('online');
    await controller.refreshPanel();

    const listCards = cards('pluginPanelBody');
    expect(listCards.map((card) => card.dataset['category'])).toEqual(['排名', '算子']);
    clickCategory('算子');
    expect(listCards[0]!.hidden).toBe(true);
    expect(listCards[1]!.hidden).toBe(false);
    expect(browse).toHaveBeenCalledTimes(1);
    expect((document.querySelector('.plugin-panel__sources') as HTMLElement).hidden).toBe(false);
  });

  it('插件安装成功后切回本地、重置筛选并定位新卡片', async () => {
    const refreshOperatorRegistry = vi.fn(async () => {});
    const refreshPluginPanel = vi.fn(async () => {});
    const setTab = vi.fn(), setCategoryFilter = vi.fn(), setFocus = vi.fn();
    const install = vi.fn(async () => ({
      ok: true, action: 'installed', artifact: artifact('a1', 'ranking'), message: '已安装',
    }));
    const card = buildCatalogCard(catalogEntry('ranking.total-score', 'ranking'),
      { install } as unknown as PluginCatalogService,
      pluginCardDeps({ refreshOperatorRegistry, refreshPluginPanel, setTab, setCategoryFilter, setFocus }));
    card.querySelector<HTMLButtonElement>('button')!.click();
    await vi.waitFor(() => expect(refreshPluginPanel).toHaveBeenCalled());

    expect(setTab).toHaveBeenCalledWith('local');
    expect(setCategoryFilter).toHaveBeenCalledWith(CATEGORY_ALL);
    expect(setFocus).toHaveBeenCalledWith({ key: 'local:a1', enableHint: true });
  });

  it('在线插件卡片的查看与复制按钮并排', () => {
    const entry = Object.assign(catalogEntry('ranking.total-score', 'ranking'), {
      remoteCode: 'export function rank() {}',
    });
    const copyText = vi.fn(async () => {});
    const card = buildCatalogCard(entry, {} as PluginCatalogService, pluginCardDeps({ copyText }));
    const buttons = Array.from(card.querySelectorAll<HTMLButtonElement>('.plugin-panel__actions button'));
    expect(buttons.slice(0, 2).map((button) => button.textContent)).toEqual(['查看', '复制']);
    buttons[0]!.click();
    expect(card.querySelector('.plugin-panel__code')?.textContent).toBe(entry.remoteCode);
    buttons[1]!.click();
    expect(copyText).toHaveBeenCalledWith(entry.remoteCode, buttons[1]);
  });
});

describe('技能 Controller / Builder：本地、在线筛选与卡片动作', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('本地技能按分类显示，筛选不重新 list', async () => {
    const list = vi.fn(async () => [
      { recipe: recipe('puzzle.tsumego'), source: 'online', enabled: true },
      { recipe: recipe('stock.quote'), source: 'online', enabled: true },
    ] as UserSkillEntry[]);
    const catalog = { userStore: () => ({ list }) };
    const controller = new ChatSkillController({
      dialog: dialog(), toggleMenu: vi.fn(),
      getCatalog: () => catalog as unknown as SkillCatalogService,
      getAvailablePrimitives: () => undefined, createAction,
      copyText: vi.fn(async () => {}), renameRow: vi.fn(),
      confirmInstall: vi.fn(async () => ({ proceed: true })),
    });
    await controller.showPanel();

    const listCards = cards('skillPanelBody');
    expect(listCards.map((card) => card.dataset['category'])).toEqual(['围棋', '财经']);
    expect(listCards[0]!.querySelector('.plugin-panel__category-tag')?.textContent).toBe('围棋');
    clickCategory('财经');
    expect(listCards[0]!.hidden).toBe(true);
    expect(listCards[1]!.hidden).toBe(false);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('在线技能分类筛选不重新 browse', async () => {
    const items: SkillBrowseItem[] = [
      { recipe: recipe('weather.wttr', '生活'), state: 'new' },
      { recipe: recipe('skill.example', '开发'), state: 'new' },
    ];
    const browse = vi.fn(async () => ({ source: skillSource, items } as SkillCatalogBrowseResult));
    const catalog = { browse };
    const controller = new ChatSkillController({
      dialog: dialog(), toggleMenu: vi.fn(),
      getCatalog: () => catalog as unknown as SkillCatalogService,
      getAvailablePrimitives: () => undefined, createAction,
      copyText: vi.fn(async () => {}), renameRow: vi.fn(),
      confirmInstall: vi.fn(async () => ({ proceed: true })),
    });
    await controller.showPanel();
    document.querySelector<HTMLButtonElement>('[data-tab="online"]')!.click();
    await vi.waitFor(() => expect(cards('skillPanelBody')).toHaveLength(2));

    const listCards = cards('skillPanelBody');
    expect(listCards.map((card) => card.dataset['category'])).toEqual(['生活', '开发']);
    clickCategory('开发');
    expect(listCards[0]!.hidden).toBe(true);
    expect(listCards[1]!.hidden).toBe(false);
    expect(browse).toHaveBeenCalledTimes(1);
  });

  it('在线技能卡片查看、复制并排；安装后定位目标且保留分类状态回调', async () => {
    const item: SkillBrowseItem = { recipe: recipe('weather.wttr'), state: 'new' };
    const install = vi.fn(async () => ({ ok: true, message: '已安装' }));
    const copyText = vi.fn(async () => {});
    const refresh = vi.fn(async () => {});
    const setFocus = vi.fn();
    const card = buildOnlineSkillCard(item, skillSource,
      skillCardDeps({ install } as unknown as SkillCatalogService, { copyText, refresh, setFocus }));
    const buttons = Array.from(card.querySelectorAll<HTMLButtonElement>('.plugin-panel__actions button'));
    expect(buttons.slice(0, 2).map((button) => button.textContent)).toEqual(['查看', '复制']);
    buttons[1]!.click();
    await vi.waitFor(() => expect(copyText).toHaveBeenCalledWith(JSON.stringify(item.recipe, null, 2), buttons[1]));
    buttons[0]!.click();
    expect(card.querySelector('.plugin-panel__code')?.textContent).toBe(JSON.stringify(item.recipe, null, 2));

    buttons.find((button) => button.textContent === '安装')!.click();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(setFocus).toHaveBeenCalledWith({ key: 'online:weather.wttr', reveal: true });
  });

  it('本地技能卡片提供查看与复制，展开内容为配方 JSON', () => {
    const entry = { recipe: recipe('weather.wttr'), source: 'local', enabled: false } as UserSkillEntry;
    const card = buildUserSkillCard(entry,
      skillCardDeps({} as SkillCatalogService));
    const buttons = Array.from(card.querySelectorAll<HTMLButtonElement>('.plugin-panel__actions button'));
    expect(buttons.slice(0, 2).map((button) => button.textContent)).toEqual(['查看', '复制']);
    buttons[0]!.click();
    expect(card.querySelector('.plugin-panel__code')?.textContent)
      .toBe(JSON.stringify(entry.recipe, null, 2));
  });

  it('定位被筛选隐藏的在线技能时临时显示目标，不改变筛选值', async () => {
    const items: SkillBrowseItem[] = [
      { recipe: recipe('puzzle.tsumego'), state: 'new' },
      { recipe: recipe('weather.wttr'), state: 'new' },
    ];
    const install = vi.fn(async () => ({ ok: true, message: '安装完成' }));
    const catalog = {
      browse: vi.fn(async () => ({ source: skillSource, items })),
      install,
    };
    const controller = new ChatSkillController({
      dialog: dialog(), toggleMenu: vi.fn(),
      getCatalog: () => catalog as unknown as SkillCatalogService,
      getAvailablePrimitives: () => undefined, createAction,
      copyText: vi.fn(async () => {}), renameRow: vi.fn(),
      confirmInstall: vi.fn(async () => ({ proceed: true })),
    });
    await controller.showPanel();
    document.querySelector<HTMLButtonElement>('[data-tab="online"]')!.click();
    await vi.waitFor(() => expect(cards('skillPanelBody')).toHaveLength(2));
    clickCategory('围棋');
    const target = cards('skillPanelBody').find((card) => card.dataset['panelKey'] === 'online:weather.wttr')!;
    expect(target.hidden).toBe(true);

    // 通过卡片真实安装回调进入 Controller 的刷新与 focus 管线。
    target.querySelector<HTMLButtonElement>('.plugin-panel__primary')!.click();
    await vi.waitFor(() => expect(install).toHaveBeenCalled());
    await vi.waitFor(() => {
      const refreshedTarget = cards('skillPanelBody')
        .find((card) => card.dataset['panelKey'] === 'online:weather.wttr');
      expect(refreshedTarget?.classList.contains('plugin-panel__card--focus')).toBe(true);
      expect(refreshedTarget?.hidden).toBe(false);
    });
    expect(categoryButtons().find((button) => button.textContent === '围棋')!
      .classList.contains('plugin-panel__category--active')).toBe(true);
    expect(catalog.browse).toHaveBeenCalledTimes(2);
  });
});
