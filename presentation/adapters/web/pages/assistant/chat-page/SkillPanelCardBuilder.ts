import type { SkillRecipe } from '../../../../../../application/skill/SkillTypes';
import type { UserSkillEntry } from '../../../../../../application/skill/dev/UserSkillStore';
import type {
  SkillBrowseItem, SkillCatalogService,
} from '../../../../../../services/skill-catalog/SkillCatalogService';
import type { SkillSource } from '../../../../../../services/skill-catalog/SkillCatalogSources';
import { skillCategory } from './ChatPageUtils';
import { appendCategoryBadge } from './ExtensionPanelUi';

export interface SkillPanelCardBuilderDeps {
  catalog: SkillCatalogService;
  availablePrimitives: ReadonlyMap<string, unknown> | undefined;
  createAction(label: string, onClick: () => void, extraClass?: string): HTMLButtonElement;
  copyText(text: string, button: HTMLButtonElement): Promise<void>;
  renameRow(
    actions: HTMLElement,
    currentId: string,
    onSave: (newId: string) => Promise<void>,
    onError: (message: string) => void,
    onCancel: () => void,
  ): void;
  refresh(): Promise<void>;
  setFocus(focus: { key: string; reveal?: boolean }): void;
  setFlash(flash: { text: string; error: boolean }): void;
  showError(message: string): void;
  confirmInstall(recipe: SkillRecipe): Promise<{ proceed: boolean; note?: string }>;
}

function buildSkillCardHead(
  recipe: SkillRecipe,
  state: { text: string; on: boolean },
): HTMLElement {
  const card = document.createElement('div');
  const category = skillCategory(recipe.id, recipe.category);
  card.dataset['category'] = category;
  card.className = 'plugin-panel__card';
  const head = document.createElement('div');
  head.className = 'plugin-panel__head';
  const name = document.createElement('span');
  name.className = 'plugin-panel__name';
  name.textContent = recipe.name;
  const badge = document.createElement('span');
  badge.className = `plugin-panel__state${state.on ? ' plugin-panel__state--on' : ''}`;
  badge.textContent = state.text;
  head.append(name, badge);
  appendCategoryBadge(head, category);
  card.appendChild(head);

  const meta = document.createElement('div');
  meta.className = 'plugin-panel__meta';
  meta.textContent = `${recipe.id} · v${recipe.version} · 原语：${recipe.primitives.join('、')}`;
  card.appendChild(meta);
  const intent = document.createElement('div');
  intent.className = 'plugin-panel__intent';
  intent.textContent = recipe.summary;
  card.appendChild(intent);
  return card;
}

function appendRecipeViewActions(
  card: HTMLElement,
  actions: HTMLElement,
  recipe: SkillRecipe,
  deps: SkillPanelCardBuilderDeps,
): void {
  const viewBtn = deps.createAction('查看', () => {
    const existing = card.querySelector('.plugin-panel__code');
    if (existing) {
      existing.remove();
      viewBtn.textContent = '查看';
      return;
    }
    const pre = document.createElement('pre');
    pre.className = 'plugin-panel__code';
    pre.textContent = JSON.stringify(recipe, null, 2);
    card.appendChild(pre);
    viewBtn.textContent = '收起';
  });
  actions.appendChild(viewBtn);
  const copyBtn = deps.createAction('复制', () => {
    void deps.copyText(JSON.stringify(recipe, null, 2), copyBtn);
  });
  actions.appendChild(copyBtn);
}

/** 本地技能卡片：启停、改 ID、删除等行为通过显式回调交给页面编排。 */
export function buildUserSkillCard(
  entry: UserSkillEntry,
  deps: SkillPanelCardBuilderDeps,
): HTMLElement {
  const { catalog } = deps;
  const recipe = entry.recipe;
  const unknown = recipe.primitives.filter((name) => !deps.availablePrimitives?.has(name));
  const origin = entry.source === 'online' ? '在线安装' : '自建';
  const state = unknown.length > 0
    ? { text: `不可用（缺原语 ${unknown.join('、')}）`, on: false }
    : { text: `${origin} · ${entry.enabled ? '已启用' : '停用'}`, on: entry.enabled };
  const card = buildSkillCardHead(recipe, state);
  const actions = document.createElement('div');
  actions.className = 'plugin-panel__actions';
  appendRecipeViewActions(card, actions, recipe, deps);

  actions.appendChild(deps.createAction(entry.enabled ? '停用' : '启用', () => {
    void (async () => {
      try {
        await catalog.userStore().setEnabled(recipe.id, !entry.enabled);
        deps.setFocus({ key: `local:${recipe.id}` });
        await deps.refresh();
      } catch (error) {
        deps.showError(`操作失败：${error instanceof Error ? error.message : String(error)}`);
      }
    })();
  }));

  if (entry.source !== 'online') {
    actions.appendChild(deps.createAction('改 ID', () => {
      deps.renameRow(
        actions,
        recipe.id,
        async (newId) => {
          await catalog.userStore().renameId(recipe.id, newId);
          deps.setFocus({ key: `local:${newId}` });
          await deps.refresh();
        },
        (message) => deps.showError(`改 ID 失败：${message}`),
        () => { void deps.refresh(); },
      );
    }));
  }

  actions.appendChild(deps.createAction('删除', () => {
    actions.replaceChildren();
    const tip = document.createElement('span');
    tip.textContent = '确认删除这条本地技能？';
    tip.style.cssText = 'color:#c23b3b;font-size:12px;align-self:center;';
    actions.appendChild(tip);
    actions.appendChild(deps.createAction('确认删除', () => {
      void (async () => {
        try {
          await catalog.userStore().remove(recipe.id);
          deps.setFlash({ text: '已删除本地技能', error: false });
          await deps.refresh();
        } catch (error) {
          deps.showError(`删除失败：${error instanceof Error ? error.message : String(error)}`);
        }
      })();
    }, 'plugin-panel__danger'));
    actions.appendChild(deps.createAction('取消', () => { void deps.refresh(); }));
  }, 'plugin-panel__danger'));

  card.appendChild(actions);
  return card;
}

/** 在线技能卡片：安装前先经页面提供的依赖插件确认闸门。 */
export function buildOnlineSkillCard(
  item: SkillBrowseItem,
  source: SkillSource,
  deps: SkillPanelCardBuilderDeps,
): HTMLElement {
  const { catalog } = deps;
  const recipe = item.recipe;
  const origin = source.official ? '官方源' : '自定义源';
  const stateText: Record<SkillBrowseItem['state'], string> = {
    new: `未安装 · ${origin}`,
    installed: `已安装 · ${origin}`,
    update: `有更新 · ${origin}`,
    unavailable: item.reason ?? '不可用',
  };
  const state = {
    text: stateText[item.state],
    on: item.state === 'installed' || item.state === 'update',
  };
  const card = buildSkillCardHead(recipe, state);
  const actions = document.createElement('div');
  actions.className = 'plugin-panel__actions';
  appendRecipeViewActions(card, actions, recipe, deps);

  if (item.state === 'new' || item.state === 'update') {
    actions.appendChild(deps.createAction(item.state === 'update' ? '更新' : '安装', () => {
      void (async () => {
        try {
          const gate = await deps.confirmInstall(recipe);
          if (!gate.proceed) {
            await deps.refresh();
            return;
          }
          const out = await catalog.install(recipe);
          const prefix = gate.note !== undefined ? `${gate.note} ` : '';
          deps.setFlash({ text: `${prefix}${out.message}`, error: !out.ok });
          if (out.ok) deps.setFocus({ key: `online:${recipe.id}`, reveal: true });
          await deps.refresh();
        } catch (error) {
          deps.showError(`安装技能失败：${error instanceof Error ? error.message : String(error)}`);
        }
      })();
    }, 'plugin-panel__primary'));
  } else if (item.state === 'installed') {
    const done = deps.createAction('已安装', () => { /* 本地已有，无需再装 */ });
    done.disabled = true;
    actions.appendChild(done);
  }
  card.appendChild(actions);
  return card;
}
