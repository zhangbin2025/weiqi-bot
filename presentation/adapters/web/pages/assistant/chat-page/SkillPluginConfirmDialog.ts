import type { SkillPluginAction } from '../../../../../../services/skill-catalog/SkillCatalogService';

/**
 * 技能安装前的依赖插件确认弹框。
 * 独立于 WebDialog，避免技能面板占用单例时发生嵌套覆盖。
 */
export function openSkillPluginConfirmDialog(
  skillName: string,
  actions: readonly SkillPluginAction[],
  createAction: (label: string, onClick: () => void, extraClass?: string) => HTMLButtonElement,
): Promise<boolean> {
  const OVERLAY_ID = 'skillPluginConfirmOverlay';
  document.getElementById(OVERLAY_ID)?.remove();
  const overlay = document.createElement('div');
  overlay.id = OVERLAY_ID;
  overlay.style.cssText =
    'position: fixed; inset: 0; z-index: 10000; display: flex;'
    + ' align-items: center; justify-content: center; background: rgba(20,18,40,.55);';
  const card = document.createElement('div');
  card.style.cssText =
    'width: min(480px, calc(100vw - 32px)); max-height: 90vh; overflow: auto;'
    + ' background: #fff; border-radius: 14px; box-shadow: 0 18px 60px rgba(0,0,0,.28);'
    + ' font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: #333;';
  overlay.appendChild(card);

  const head = document.createElement('div');
  head.style.cssText = 'padding: 18px 20px 10px; border-bottom: 1px solid #eee;';
  const title = document.createElement('h3');
  title.textContent = '安装技能前请确认';
  title.style.cssText = 'margin: 0 0 6px; font-size: 17px; color: #333;';
  head.appendChild(title);
  head.appendChild(dialogText(
    `技能「${skillName}」依赖下列插件。确认后会自动安装 / 启用它们，再安装技能。`,
    'margin: 0; font-size: 13px; line-height: 1.6; color: #555;',
  ));
  card.appendChild(head);

  const body = document.createElement('div');
  body.style.cssText = 'padding: 14px 20px;';
  const list = document.createElement('ul');
  list.style.cssText = 'margin: 0; padding-left: 20px; font-size: 13px; line-height: 1.9; color: #333;';
  const kindText: Readonly<Record<SkillPluginAction['kind'], string>> = {
    install: '安装并启用',
    update: '更新并启用',
    enable: '启用（已安装、当前停用）',
  };
  for (const action of actions) {
    const li = document.createElement('li');
    li.textContent = `${action.name}（${action.resourceId}）：${kindText[action.kind]}`;
    list.appendChild(li);
  }
  body.appendChild(list);
  body.appendChild(dialogText(
    '插件源码来自当前在线插件源，安装前照旧做兼容性检查与 QuickJS 沙箱试跑；'
    + '启用只针对上面这些依赖插件，不影响其它插件。',
    'margin: 12px 0 0; font-size: 11px; line-height: 1.6; color: #888;',
  ));
  body.appendChild(dialogText(
    '点「放弃安装技能」或关闭本框，则本次不安装技能，也不安装 / 启用任何插件。',
    'margin: 6px 0 0; font-size: 11px; line-height: 1.6; color: #8a6d00;',
  ));
  card.appendChild(body);

  const foot = document.createElement('div');
  foot.style.cssText =
    'display: flex; justify-content: flex-end; gap: 10px; padding: 12px 20px 18px;'
    + ' border-top: 1px solid #eee; flex-wrap: wrap;';
  card.appendChild(foot);
  document.body.appendChild(overlay);

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      resolve(value);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') finish(false);
    };
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) finish(false);
    });
    const cancel = createAction('放弃安装技能', () => finish(false));
    cancel.style.cssText =
      'padding: 8px 16px; border: 1px solid #ddd; border-radius: 8px;'
      + ' background: #fff; color: #666; font-size: 13px; cursor: pointer;';
    foot.appendChild(cancel);
    const confirm = createAction('确认安装（技能 + 依赖插件）', () => finish(true),
      'plugin-panel__primary');
    confirm.style.cssText =
      'padding: 8px 18px; border: 0; border-radius: 8px; background: #5b4b9e;'
      + ' color: #fff; font-size: 13px; font-weight: 600; cursor: pointer;';
    foot.appendChild(confirm);
    confirm.focus();
  });
}

function dialogText(text: string, css: string): HTMLParagraphElement {
  const el = document.createElement('p');
  el.textContent = text;
  el.style.cssText = css;
  return el;
}
