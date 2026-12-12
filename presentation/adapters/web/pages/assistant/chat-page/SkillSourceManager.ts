import type { SkillCatalogService } from '../../../../../../services/skill-catalog/SkillCatalogService';
import type { SkillSource } from '../../../../../../services/skill-catalog/SkillCatalogSources';

export interface SkillSourceManagerDeps {
  catalog: SkillCatalogService;
  createAction(label: string, onClick: () => void, extraClass?: string): HTMLButtonElement;
  refresh(force?: boolean): Promise<void>;
  setFlash(flash: { text: string; error: boolean }): void;
  showError(message: string): void;
}

/** 技能源配置面板：默认只显示当前源，编辑与刷新行为由页面注入。 */
export function buildSkillSourceManager(
  source: SkillSource,
  deps: SkillSourceManagerDeps,
): HTMLElement {
  const { catalog, createAction, refresh, setFlash, showError } = deps;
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

  const editBtn = createAction('修改', () => {
    config.hidden = !config.hidden;
    editBtn.textContent = config.hidden ? '修改' : '收起';
    if (!config.hidden) input.focus();
  }, 'plugin-panel__primary');
  const refreshBtn = createAction('刷新', () => { void refresh(true); });
  refreshBtn.title = '忽略浏览器缓存，重新读取在线源';
  head.append(info, editBtn, refreshBtn);
  box.appendChild(head);

  const row = document.createElement('div');
  row.className = 'plugin-panel__source-add';
  const saveBtn = createAction('保存', () => {
    const raw = input.value.trim();
    if (!raw) return;
    void (async () => {
      try {
        await catalog.setSource(raw);
        setFlash({ text: '技能源已更新', error: false });
        await refresh();
      } catch (error) {
        showError(`保存失败：${error instanceof Error ? error.message : String(error)}`);
      }
    })();
  }, 'plugin-panel__primary');
  row.append(input, saveBtn);
  config.appendChild(row);

  if (!source.official) {
    config.appendChild(createAction('恢复官方默认源', () => {
      void (async () => {
        try {
          await catalog.resetSource();
          setFlash({ text: '已恢复官方默认源', error: false });
          await refresh();
        } catch (error) {
          showError(`恢复失败：${error instanceof Error ? error.message : String(error)}`);
        }
      })();
    }));
  }
  const hint = document.createElement('div');
  hint.className = 'plugin-panel__sources-hint';
  hint.textContent = '自定义源内容未经官方审核；技能配方只声明宿主已有的原语，绝不执行远程代码。';
  config.appendChild(hint);
  box.appendChild(config);
  return box;
}
