import {
  CATEGORY_ALL, normalizeCategory,
  type CategoryFilter, type ExtensionCategory,
} from './ChatPageUtils';

export type CreatePanelAction = (
  label: string, onClick: () => void, extraClass?: string,
) => HTMLButtonElement;

export function createPanelMessage(text: string): HTMLElement {
  const div = document.createElement('div');
  div.className = 'plugin-panel__empty';
  div.textContent = text;
  return div;
}

export function appendCategoryBadge(head: HTMLElement, category: ExtensionCategory): void {
  const tag = document.createElement('span');
  tag.className = 'plugin-panel__category-tag';
  tag.textContent = category;
  head.appendChild(tag);
}

export function applyCategoryFilter(body: HTMLElement, selected: CategoryFilter): void {
  if (selected === CATEGORY_ALL) return;
  body.querySelectorAll<HTMLElement>('.plugin-panel__card').forEach((card) => {
    if (card.dataset['category'] !== selected) card.hidden = true;
  });
}

/**
 * 分类标签条只展示当前列表实际出现的分类。
 * 当前筛选值即使因列表变化消失，也保留入口让用户能切回「全部」。
 */
export function buildCategoryBar(
  container: HTMLElement,
  present: readonly ExtensionCategory[],
  current: CategoryFilter,
  onSelect: (next: CategoryFilter) => void,
  createAction: CreatePanelAction,
): void {
  container.replaceChildren();
  const seen = new Set<ExtensionCategory>();
  const ordered: ExtensionCategory[] = [];
  for (const rawCategory of present) {
    const category = normalizeCategory(rawCategory);
    if (category !== undefined && !seen.has(category)) {
      seen.add(category);
      ordered.push(category);
    }
  }
  if (current !== CATEGORY_ALL && !seen.has(current)) ordered.unshift(current);
  const makeButton = (label: string, value: CategoryFilter): HTMLButtonElement => {
    const button = createAction(label, () => onSelect(value), 'plugin-panel__category');
    button.dataset['category'] = value;
    if (value === current) button.classList.add('plugin-panel__category--active');
    return button;
  };
  container.appendChild(makeButton('全部', CATEGORY_ALL));
  for (const category of ordered) container.appendChild(makeButton(category, category));
}

export function applyCategorySelection(
  barId: string,
  bodyId: string,
  next: CategoryFilter,
  onSelect: (next: CategoryFilter) => void,
  createAction: CreatePanelAction,
): void {
  const body = document.getElementById(bodyId);
  const bar = document.getElementById(barId);
  if (!body) return;
  const present: ExtensionCategory[] = [];
  body.querySelectorAll<HTMLElement>('.plugin-panel__card').forEach((card) => {
    const category = normalizeCategory(card.dataset['category']);
    if (category !== undefined && !present.includes(category)) present.push(category);
    card.hidden = false;
  });
  if (bar) buildCategoryBar(bar, present, next, onSelect, createAction);
  applyCategoryFilter(body, next);
}
/** 面板内短暂显示操作错误；具体挂载到哪个面板由调用方指定。 */
export function showPanelError(bodyId: string, rootId: string, message: string): void {
  const body = document.getElementById(bodyId) ?? document.getElementById(rootId);
  if (!body) return;
  const tip = document.createElement('div');
  tip.className = 'plugin-panel__empty';
  tip.style.color = '#c23b3b';
  tip.textContent = message;
  body.prepend(tip);
  setTimeout(() => tip.remove(), 3000);
}
