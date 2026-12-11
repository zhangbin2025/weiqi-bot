/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginArtifact } from '../../../../../domain/plugin/types';
import type { WebDialog } from '../../../components/Dialog';
import type { PluginCatalogService } from '../../../../../services/plugin-catalog/PluginCatalogService';
import { ChatPluginController } from '../chat-page/ChatPluginController';
import type { PluginSystem } from '../../../../../application/plugin/PluginSystem';
import type { UserSkillEntry } from '../../../../../application/skill/dev/UserSkillStore';
import type { SkillRecipe } from '../../../../../application/skill/SkillTypes';
import type { SkillBrowseItem, SkillCatalogService } from '../../../../../services/skill-catalog/SkillCatalogService';
import type { SkillSource } from '../../../../../services/skill-catalog/SkillCatalogSources';
import { buildPluginCard, type PluginPanelCardBuilderDeps } from '../chat-page/PluginPanelCardBuilder';
import { buildOnlineSkillCard, buildUserSkillCard, type SkillPanelCardBuilderDeps } from '../chat-page/SkillPanelCardBuilder';
import { buildSkillSourceManager } from '../chat-page/SkillSourceManager';

function createAction(label: string, onClick: () => void, extraClass?: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  if (extraClass) button.className = extraClass;
  button.addEventListener('click', onClick);
  return button;
}

function button(root: ParentNode, label: string): HTMLButtonElement {
  const found = Array.from(root.querySelectorAll('button')).find((item) => item.textContent === label);
  if (!found) throw new Error(`找不到按钮「${label}」`);
  return found;
}

function pluginArtifact(enabled = false): PluginArtifact {
  return {
    id: 'local.rank', pointId: 'ranking', name: '排名插件', version: 1,
    enabled, intent: '排名', code: 'export function rank() {}', updatedAt: 0,
  } as unknown as PluginArtifact;
}

function skillEntry(enabled = false): UserSkillEntry {
  const recipe: SkillRecipe = {
    schemaVersion: 1, id: 'local.note', version: 1, name: '本地技能',
    summary: '本地测试', primitives: [], prompt: '执行本地任务',
  };
  return { recipe, source: 'custom', enabled, updatedAt: 0 } as UserSkillEntry;
}

function pluginDeps(overrides: Partial<PluginPanelCardBuilderDeps> = {}): PluginPanelCardBuilderDeps {
  return {
    createAction, copyText: vi.fn(async () => {}), formatTime: String,
    renameRow: vi.fn(), refreshOperatorRegistry: vi.fn(async () => {}),
    refreshPluginPanel: vi.fn(async () => {}), setFlash: vi.fn(),
    setTab: vi.fn(), setCategoryFilter: vi.fn(), setFocus: vi.fn(), showError: vi.fn(),
    ...overrides,
  };
}

function skillDeps(catalog: SkillCatalogService, overrides: Partial<SkillPanelCardBuilderDeps> = {}): SkillPanelCardBuilderDeps {
  return {
    catalog, availablePrimitives: new Map(), createAction, copyText: vi.fn(async () => {}),
    renameRow: vi.fn(), refresh: vi.fn(async () => {}), setFocus: vi.fn(),
    setFlash: vi.fn(), showError: vi.fn(),
    confirmInstall: vi.fn(async () => ({ proceed: true })),
    ...overrides,
  };
}

describe('本地插件卡片操作', () => {
  it('启用 / 停用后刷新算子表并重新读取卡片', async () => {
    const setEnabled = vi.fn(async () => {});
    const refreshOperatorRegistry = vi.fn(async () => {});
    const refreshPluginPanel = vi.fn(async () => {});
    const plugin = { artifacts: { setEnabled, remove: vi.fn() } };
    const card = buildPluginCard(pluginArtifact(false), plugin as unknown as PluginSystem,
      pluginDeps({ refreshOperatorRegistry, refreshPluginPanel }));
    button(card, '启用').click();
    await vi.waitFor(() => expect(refreshPluginPanel).toHaveBeenCalledTimes(1));
    expect(setEnabled).toHaveBeenCalledWith('local.rank', true);
    expect(refreshOperatorRegistry).toHaveBeenCalledTimes(1);
  });

  it('删除必须二次确认；确认后移除工件、刷新算子表和卡片', async () => {
    const remove = vi.fn(async () => {});
    const refreshOperatorRegistry = vi.fn(async () => {});
    const refreshPluginPanel = vi.fn(async () => {});
    const plugin = { artifacts: { setEnabled: vi.fn(), remove } };
    const card = buildPluginCard(pluginArtifact(), plugin as unknown as PluginSystem,
      pluginDeps({ refreshOperatorRegistry, refreshPluginPanel }));
    button(card, '删除').click();
    expect(remove).not.toHaveBeenCalled();
    button(card, '确认删除').click();
    await vi.waitFor(() => expect(remove).toHaveBeenCalledWith('local.rank'));
    expect(refreshOperatorRegistry).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(refreshPluginPanel).toHaveBeenCalledTimes(1));
  });

  it('启用失败时显示错误，不刷新面板', async () => {
    const refreshPluginPanel = vi.fn(async () => {});
    const showError = vi.fn();
    const plugin = { artifacts: { setEnabled: vi.fn(async () => { throw new Error('storage failed'); }), remove: vi.fn() } };
    const card = buildPluginCard(pluginArtifact(), plugin as unknown as PluginSystem,
      pluginDeps({ refreshPluginPanel, showError }));
    button(card, '启用').click();
    await vi.waitFor(() => expect(showError).toHaveBeenCalledWith('操作失败：storage failed'));
    expect(refreshPluginPanel).not.toHaveBeenCalled();
  });
});

describe('本地技能卡片操作', () => {
  it('启用 / 停用后刷新列表并定位原条目', async () => {
    const setEnabled = vi.fn(async () => {});
    const refresh = vi.fn(async () => {});
    const setFocus = vi.fn();
    const catalog = { userStore: () => ({ setEnabled, remove: vi.fn(), renameId: vi.fn() }) };
    const card = buildUserSkillCard(skillEntry(false),
      skillDeps(catalog as unknown as SkillCatalogService, { refresh, setFocus }));
    button(card, '启用').click();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(setEnabled).toHaveBeenCalledWith('local.note', true);
    expect(setFocus).toHaveBeenCalledWith({ key: 'local:local.note' });
  });

  it('删除先展示确认，确认后删除并显示成功提示', async () => {
    const remove = vi.fn(async () => {});
    const refresh = vi.fn(async () => {});
    const setFlash = vi.fn();
    const catalog = { userStore: () => ({ setEnabled: vi.fn(), remove, renameId: vi.fn() }) };
    const card = buildUserSkillCard(skillEntry(),
      skillDeps(catalog as unknown as SkillCatalogService, { refresh, setFlash }));
    button(card, '删除').click();
    expect(remove).not.toHaveBeenCalled();
    button(card, '确认删除').click();
    await vi.waitFor(() => expect(remove).toHaveBeenCalledWith('local.note'));
    expect(setFlash).toHaveBeenCalledWith({ text: '已删除本地技能', error: false });
    expect(refresh).toHaveBeenCalledTimes(1);
  });


  it('在线技能安装抛错时显示错误，不产生未处理拒绝', async () => {
    const showError = vi.fn();
    const recipe: SkillRecipe = {
      schemaVersion: 1, id: 'weather.wttr', version: 1, name: '天气',
      summary: '天气查询', primitives: [], prompt: '查询天气',
    };
    const item: SkillBrowseItem = { recipe, state: 'new' };
    const catalog = { install: vi.fn(async () => { throw new Error('catalog offline'); }) };
    const card = buildOnlineSkillCard(item, { url: 'https://skills.example/index.json', official: true },
      skillDeps(catalog as unknown as SkillCatalogService, {
        showError, confirmInstall: vi.fn(async () => ({ proceed: true })),
      }));
    button(card, '安装').click();
    await vi.waitFor(() => expect(showError).toHaveBeenCalledWith('安装技能失败：catalog offline'));
  });

  it('删除失败时显示错误且不刷新列表', async () => {
    const refresh = vi.fn(async () => {});
    const showError = vi.fn();
    const catalog = { userStore: () => ({ setEnabled: vi.fn(), remove: vi.fn(async () => { throw new Error('disk full'); }), renameId: vi.fn() }) };
    const card = buildUserSkillCard(skillEntry(),
      skillDeps(catalog as unknown as SkillCatalogService, { refresh, showError }));
    button(card, '删除').click();
    button(card, '确认删除').click();
    await vi.waitFor(() => expect(showError).toHaveBeenCalledWith('删除失败：disk full'));
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('技能源管理', () => {
  beforeEach(() => { document.body.replaceChildren(); });

  it('自定义源保存后刷新；可恢复官方默认源', async () => {
    const setSource = vi.fn(async () => {});
    const resetSource = vi.fn(async () => {});
    const refresh = vi.fn(async () => {});
    const setFlash = vi.fn();
    const catalog = { setSource, resetSource };
    const source: SkillSource = { url: 'https://custom.example/skills.json', official: false };
    const manager = buildSkillSourceManager(source, {
      catalog: catalog as unknown as SkillCatalogService, createAction, refresh, setFlash, showError: vi.fn(),
    });
    document.body.appendChild(manager);
    button(manager, '修改').click();
    const input = manager.querySelector('input')!;
    input.value = 'https://next.example/skills.json';
    button(manager, '保存').click();
    await vi.waitFor(() => expect(setSource).toHaveBeenCalledWith('https://next.example/skills.json'));
    expect(setFlash).toHaveBeenCalledWith({ text: '技能源已更新', error: false });
    expect(refresh).toHaveBeenCalledTimes(1);

    button(manager, '恢复官方默认源').click();
    await vi.waitFor(() => expect(resetSource).toHaveBeenCalledTimes(1));
    expect(setFlash).toHaveBeenLastCalledWith({ text: '已恢复官方默认源', error: false });
    expect(refresh).toHaveBeenCalledTimes(2);
  });


  it('插件自定义源保存后重新读取；恢复默认源后再次刷新', async () => {
    let currentSource = { url: 'https://custom.example/plugins.json', official: false };
    const setSource = vi.fn(async (url: string) => { currentSource = { url, official: false }; });
    const resetSource = vi.fn(async () => { currentSource = { url: 'https://official.example/plugins.json', official: true }; });
    const browse = vi.fn(async () => ({ entries: [], failures: [] }));
    const catalog = {
      browse, currentSource: vi.fn(async () => currentSource), setSource, resetSource,
    };
    const dialog: WebDialog = {
      show: vi.fn(async (options: { content?: string }) => { document.body.innerHTML = options.content ?? ''; }),
    } as unknown as WebDialog;
    const controller = new ChatPluginController({
      dialog, toggleMenu: vi.fn(), getPlugin: () => undefined,
      getCatalog: () => catalog as unknown as PluginCatalogService,
      createAction, copyText: vi.fn(async () => {}), formatTime: String,
      renameRow: vi.fn(), refreshOperatorRegistry: vi.fn(async () => {}),
      refreshBuiltinPanel: vi.fn(async () => {}),
    });
    controller.setTab('online');
    document.body.innerHTML = '<div id="pluginPanelRoot"><div id="pluginPanelTabs"></div>'
      + '<div id="pluginPanelCategories"></div><div id="pluginPanelBody"></div></div>';
    await controller.refreshPanel();
    const manager = document.querySelector('.plugin-panel__sources')!;
    button(manager, '修改').click();
    manager.querySelector<HTMLInputElement>('input')!.value = 'https://next.example/plugins.json';
    button(manager, '保存').click();
    await vi.waitFor(() => expect(setSource).toHaveBeenCalledWith('https://next.example/plugins.json'));
    await vi.waitFor(() => expect(browse).toHaveBeenCalledTimes(2));
    expect(currentSource.url).toBe('https://next.example/plugins.json');

    // browse 被调用不代表 Promise.all 和面板渲染已完成；等待新节点实际挂载。
    const refreshedManager = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('.plugin-panel__sources');
      expect(element).not.toBeNull();
      return element!;
    });
    button(refreshedManager, '修改').click();
    button(refreshedManager, '恢复官方默认源').click();
    await vi.waitFor(() => expect(resetSource).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(browse).toHaveBeenCalledTimes(3));
    expect(currentSource.official).toBe(true);
  });

  it('空地址不保存；保存失败时显示错误且不刷新', async () => {
    const setSource = vi.fn(async () => { throw new Error('invalid source'); });
    const refresh = vi.fn(async () => {});
    const showError = vi.fn();
    const manager = buildSkillSourceManager(
      { url: 'https://custom.example/skills.json', official: false },
      {
        catalog: { setSource, resetSource: vi.fn() } as unknown as SkillCatalogService,
        createAction, refresh, setFlash: vi.fn(), showError,
      },
    );
    button(manager, '修改').click();
    const input = manager.querySelector('input')!;
    input.value = '';
    button(manager, '保存').click();
    expect(setSource).not.toHaveBeenCalled();
    input.value = 'https://broken.example/skills.json';
    button(manager, '保存').click();
    await vi.waitFor(() => expect(showError).toHaveBeenCalledWith('保存失败：invalid source'));
    expect(refresh).not.toHaveBeenCalled();
  });
});
