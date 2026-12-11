import type { PluginArtifact } from '../../../../../../domain/plugin/types';
import type { PluginSystem } from '../../../../../../application/plugin/PluginSystem';
import type { PluginCatalogService } from '../../../../../../services/plugin-catalog/PluginCatalogService';
import type { CatalogEntry } from '../../../../../../services/plugin-catalog/PluginCatalogTypes';
import { CATEGORY_ALL, pluginCategory } from './ChatPageUtils';
import { appendCategoryBadge } from './ExtensionPanelUi';

export interface PluginPanelCardBuilderDeps {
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
  refreshPluginPanel(): Promise<void>;
  setFlash(flash: { text: string; error: boolean }): void;
  setTab(tab: 'local' | 'online' | 'builtin'): void;
  setCategoryFilter(category: typeof CATEGORY_ALL): void;
  setFocus(focus: { key: string; enableHint?: boolean }): void;
  showError(message: string): void;
}

function appendCodeView(
  card: HTMLElement,
  actions: HTMLElement,
  code: string,
  deps: PluginPanelCardBuilderDeps,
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
    pre.textContent = code;
    card.appendChild(pre);
    viewBtn.textContent = '收起';
  });
  actions.appendChild(viewBtn);
  const copyBtn = deps.createAction('复制', () => { void deps.copyText(code, copyBtn); });
  actions.appendChild(copyBtn);
}

/** 本地插件卡片：仅构建 DOM，操作结果与面板状态通过 deps 回调交回页面。 */
export function buildPluginCard(
  artifact: PluginArtifact,
  plugin: PluginSystem,
  deps: PluginPanelCardBuilderDeps,
): HTMLElement {
  const card = document.createElement('div');
  card.className = 'plugin-panel__card';
  const head = document.createElement('div');
  head.className = 'plugin-panel__head';
  const name = document.createElement('span');
  name.className = 'plugin-panel__name';
  name.textContent = artifact.name;
  appendCategoryBadge(head, pluginCategory(artifact.pointId, artifact.category));
  const state = document.createElement('span');
  state.className = `plugin-panel__state${artifact.enabled ? ' plugin-panel__state--on' : ''}`;
  state.textContent = artifact.enabled ? '已启用' : '停用';
  head.append(name, state);
  card.appendChild(head);

  const meta = document.createElement('div');
  meta.className = 'plugin-panel__meta';
  meta.textContent = `${artifact.id} · ${artifact.pointId} · v${artifact.version} · ${deps.formatTime(artifact.updatedAt)}`;
  card.appendChild(meta);
  const intent = document.createElement('div');
  intent.className = 'plugin-panel__intent';
  intent.textContent = artifact.intent;
  card.appendChild(intent);

  const actions = document.createElement('div');
  actions.className = 'plugin-panel__actions';
  appendCodeView(card, actions, artifact.code, deps);

  if (artifact.catalogRef === undefined) {
    actions.appendChild(deps.createAction('改 ID', () => {
      deps.renameRow(
        actions,
        artifact.id,
        async (newId) => {
          await plugin.renameArtifact(artifact.id, newId);
          await deps.refreshOperatorRegistry();
          deps.setFocus({ key: `local:${newId}` });
          await deps.refreshPluginPanel();
        },
        (message) => deps.showError(`改 ID 失败：${message}`),
        () => { void deps.refreshPluginPanel(); },
      );
    }));
  }

  actions.appendChild(deps.createAction(artifact.enabled ? '停用' : '启用', () => {
    void (async () => {
      try {
        await plugin.artifacts.setEnabled(artifact.id, !artifact.enabled);
        await deps.refreshOperatorRegistry();
        deps.setFocus({ key: `local:${artifact.id}` });
        await deps.refreshPluginPanel();
      } catch (error) {
        deps.showError(`操作失败：${error instanceof Error ? error.message : String(error)}`);
      }
    })();
  }));

  actions.appendChild(deps.createAction('删除', () => {
    actions.replaceChildren();
    const tip = document.createElement('span');
    tip.textContent = '确认删除该插件？';
    tip.style.cssText = 'color:#c23b3b;font-size:12px;align-self:center;';
    actions.appendChild(tip);
    actions.appendChild(deps.createAction('确认删除', () => {
      void (async () => {
        try {
          await plugin.artifacts.remove(artifact.id);
          await deps.refreshOperatorRegistry();
          await deps.refreshPluginPanel();
        } catch (error) {
          deps.showError(`删除失败：${error instanceof Error ? error.message : String(error)}`);
        }
      })();
    }, 'plugin-panel__danger'));
    actions.appendChild(deps.createAction('取消', () => { void deps.refreshPluginPanel(); }));
  }, 'plugin-panel__danger'));

  card.appendChild(actions);
  return card;
}

/** 在线目录卡片：安装成功后切回本地列表并定位到新工件。 */
export function buildCatalogCard(
  entry: CatalogEntry,
  catalog: PluginCatalogService,
  deps: PluginPanelCardBuilderDeps,
): HTMLElement {
  const card = document.createElement('div');
  card.className = 'plugin-panel__card';
  const head = document.createElement('div');
  head.className = 'plugin-panel__head';
  const name = document.createElement('span');
  name.className = 'plugin-panel__name';
  name.textContent = entry.name;
  appendCategoryBadge(head, pluginCategory(entry.pointId, entry.category));
  const state = document.createElement('span');
  state.className = 'plugin-panel__state';
  const stateText: Record<CatalogEntry['state'], string> = {
    new: '未安装', update: '有更新', installed: '已安装',
    incompatible: '不兼容', unavailable: '不可用', 'tool-only': '仅声明',
  };
  state.textContent = stateText[entry.state];
  if (entry.state === 'installed' || entry.state === 'update') {
    state.classList.add('plugin-panel__state--on');
  }
  head.append(name, state);
  card.appendChild(head);

  const desc = document.createElement('div');
  desc.className = 'plugin-panel__intent';
  desc.textContent = entry.reason ?? entry.summary;
  if (entry.reason !== undefined) desc.style.color = '#c23b3b';
  if (entry.cached && desc.textContent !== '') desc.textContent += '（离线缓存）';
  card.appendChild(desc);

  const actions = document.createElement('div');
  actions.className = 'plugin-panel__actions';
  if (entry.kind === 'plugin' && entry.remoteCode !== undefined) {
    appendCodeView(card, actions, entry.remoteCode, deps);
  }

  const installable = entry.kind === 'plugin'
    && (entry.state === 'new' || entry.state === 'update');
  if (installable) {
    const label = entry.state === 'update' ? '更新' : '安装';
    const button = deps.createAction(label, () => {
      void (async () => {
        button.disabled = true;
        button.textContent = '处理中…';
        try {
          const result = await catalog.install(entry);
          const message = result.warning === undefined
            ? result.message
            : `${result.message}（${result.warning}）`;
          deps.setFlash({ text: message, error: !result.ok });
          if (result.ok) {
            deps.setTab('local');
            deps.setCategoryFilter(CATEGORY_ALL);
            if (result.artifact !== undefined) {
              deps.setFocus(result.action === 'installed'
                ? { key: `local:${result.artifact.id}`, enableHint: true }
                : { key: `local:${result.artifact.id}` });
            }
          }
          if (result.ok) await deps.refreshOperatorRegistry();
          await deps.refreshPluginPanel();
        } catch (error) {
          button.disabled = false;
          button.textContent = label;
          deps.showError(`操作失败：${error instanceof Error ? error.message : String(error)}`);
        }
      })();
    }, 'plugin-panel__primary');
    actions.appendChild(button);
  } else if (entry.kind === 'plugin') {
    const disabled = deps.createAction(
      entry.state === 'installed' ? '已安装' : '不可安装',
      () => { /* 状态不允许安装 */ },
    );
    disabled.disabled = true;
    actions.appendChild(disabled);
  }
  card.appendChild(actions);
  return card;
}
