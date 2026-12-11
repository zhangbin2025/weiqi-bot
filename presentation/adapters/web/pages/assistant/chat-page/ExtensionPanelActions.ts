import {
  isValidResourceId, normalizeResourceId, RESOURCE_ID_HINT,
} from '../../../../../../application/skill/ResourceId';

export function createExtensionAction(
  label: string,
  onClick: () => void,
  extraClass = '',
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  if (extraClass) button.className = extraClass;
  button.addEventListener('click', onClick);
  return button;
}

export async function copyExtensionText(text: string, button: HTMLButtonElement): Promise<void> {
  const original = button.textContent ?? '复制';
  const done = (): void => {
    button.textContent = '已复制';
    setTimeout(() => { button.textContent = original; }, 2000);
  };
  try {
    await navigator.clipboard.writeText(text);
    done();
  } catch {
    // 非安全上下文 / WebView 兜底：textarea + execCommand
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try { document.execCommand('copy'); } catch { /* 复制失败也不阻断面板 */ }
    textarea.remove();
    done();
  }
}

/** 内联改 ID 行；落库、刷新、定位和错误展示均由调用方注入。 */
export function buildInlineRenameRow(
  actions: HTMLElement,
  currentId: string,
  onSave: (newId: string) => Promise<void>,
  onError: (message: string) => void,
  onCancel: () => void,
  createAction: (label: string, onClick: () => void, extraClass?: string) => HTMLButtonElement,
): void {
  actions.replaceChildren();
  const tip = document.createElement('span');
  tip.textContent = '新 ID：';
  tip.style.cssText = 'font-size:12px;align-self:center;';
  const input = document.createElement('input');
  input.type = 'text';
  input.value = currentId;
  input.className = 'plugin-panel__source-input';
  input.setAttribute('aria-label', '新的发布用 id');
  const save = createAction('保存', () => {
    void (async () => {
      const raw = input.value.trim();
      if (!isValidResourceId(raw)) {
        onError(`id 不合法：${RESOURCE_ID_HINT}。这条规则与 weiqi-assets 资源仓一致。`);
        return;
      }
      const newId = normalizeResourceId(raw);
      if (newId === currentId) {
        onError('新 id 与当前相同，无需改动。');
        return;
      }
      try {
        await onSave(newId);
      } catch (error) {
        onError(error instanceof Error ? error.message : String(error));
      }
    })();
  }, 'plugin-panel__primary');
  const cancel = createAction('取消', onCancel);
  actions.append(tip, input, save, cancel);
  input.focus();
  input.select();
}
