/**
 * Web Dialog 组件
 */
import type { IDialog, IDialogConfig, DialogResult } from '../../../core/interfaces';
export class WebDialog implements IDialog {
  private overlay: HTMLElement;
  private dialog: HTMLElement;
  private contentContainer: HTMLElement;
  private resolvePromise?: ((value: boolean | string | null) => void) | undefined;
  constructor() {
    this.overlay = document.createElement('div');
    this.overlay.className = 'web-dialog-overlay';
    this.overlay.style.cssText = `
      position: fixed; top: 0; left: 0; right: 0; bottom: 0;
      background: rgba(0, 0, 0, 0.5); display: none;
      justify-content: center; align-items: center; z-index: 1000;
    `;
    this.dialog = document.createElement('div');
    this.dialog.className = 'web-dialog';
    // min-width 用 min(300px, 100vw-80px)：宽屏(>=380px)仍是 300px，观感不变；
    // 窄屏降到「视口 - 80px」，保证容器总宽 <= 100vw - 40px（左右各留 20px）。
    // 80px = 容器自身 padding 40px + 期望左右外边距 40px，来源与任何具体页面无关；
    // 300px 是 content-box 硬下限，叠加 40px padding 后实为 340px，会在 <340px 视口溢出。
    this.dialog.style.cssText = `
      background: white; padding: 20px; border-radius: 8px;
      min-width: min(300px, calc(100vw - 80px)); max-width: 500px;
    `;
    this.contentContainer = document.createElement('div');
    this.contentContainer.className = 'web-dialog__content';
    this.overlay.appendChild(this.dialog);
    this.overlay.addEventListener('click', (e) => {
      if (e.target === this.overlay) this.close();
    });
  }
  async show(config: IDialogConfig): Promise<DialogResult> {
    const {
      title,
      content,
      type = 'alert',
// placeholder removed - not in IDialogConfig
      confirmText = '确定',
      cancelText = '取消'
    } = config;
    this.dialog.innerHTML = '';
    if (title) {
      const titleEl = document.createElement('h3');
      titleEl.textContent = title;
      titleEl.style.cssText = 'margin: 0 0 16px 0; font-size: 18px;';
      this.dialog.appendChild(titleEl);
    }
    this.contentContainer.innerHTML = '';
    if (content) {
      this.contentContainer.innerHTML = content;
    }
    this.dialog.appendChild(this.contentContainer);
    let inputEl: HTMLInputElement | null = null;
    if (type === 'prompt') {
      inputEl = document.createElement('input');
      inputEl.type = config.inputType ?? 'text';
      inputEl.placeholder = config.inputPlaceholder ?? '';
      inputEl.value = config.inputDefaultValue ?? '';
      inputEl.autocomplete = 'off';
      inputEl.style.cssText = 'width: 100%; padding: 8px; margin-top: 12px; box-sizing: border-box;';
      this.dialog.appendChild(inputEl);
    }
    const buttonContainer = document.createElement('div');
    buttonContainer.className = 'web-dialog__buttons';
    // flex-wrap 会让内联二次确认条另起一行；确认条由调用方插进这个容器。
    buttonContainer.style.cssText = 'margin-top: 20px; display: flex; gap: 12px; justify-content: center; flex-wrap: wrap;';
    if (type === 'custom' && config.buttons) {
      for (const btn of config.buttons) {
        const button = document.createElement('button');
        button.className = 'web-dialog__btn';
        // 供调用方按 id 定位（如 Token 面板把「清除统计」改成内联二次确认），
        // 纯属性，不改变任何现有行为。
        button.dataset['btnId'] = btn.id;
        button.textContent = btn.text;
        const isCancel = btn.id === 'cancel';
        button.style.cssText = isCancel
          ? 'padding: 12px 24px; min-width: 100px; border: none; border-radius: 8px; background: #f0f0f0; color: #333; font-size: 16px; cursor: pointer; white-space: nowrap; display: inline-flex; align-items: center; justify-content: center;'
          : 'padding: 12px 24px; min-width: 100px; border: none; border-radius: 8px; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; font-size: 16px; cursor: pointer; white-space: nowrap; display: inline-flex; align-items: center; justify-content: center;';
        button.onclick = () => {
          // keepOpen 按钮由调用方接管（例如内联二次确认），不改弹窗生命周期。
          if (btn.keepOpen) return;
          this.resolvePromise?.(btn.id);
          this.close();
        };
        buttonContainer.appendChild(button);
      }
    } else if (type !== 'alert') {
      const cancelBtn = document.createElement('button');
      cancelBtn.textContent = cancelText;
      cancelBtn.style.cssText = `
        padding: 12px 24px;
        min-width: 100px;
        border: none;
        border-radius: 8px;
        background: #f0f0f0;
        color: #333;
        font-size: 16px;
        cursor: pointer;
        white-space: nowrap;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      `;
      cancelBtn.onmouseover = () => cancelBtn.style.background = '#e0e0e0';
      cancelBtn.onmouseout = () => cancelBtn.style.background = '#f0f0f0';
      cancelBtn.onclick = () => this.close();
      buttonContainer.appendChild(cancelBtn);
      const confirmBtn = document.createElement('button');
    confirmBtn.textContent = confirmText;
    confirmBtn.style.cssText = `
      padding: 12px 24px;
      min-width: 100px;
      border: none;
      border-radius: 8px;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      font-size: 16px;
      cursor: pointer;
      white-space: nowrap;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    `;
    confirmBtn.onmouseover = () => confirmBtn.style.opacity = '0.9';
    confirmBtn.onmouseout = () => confirmBtn.style.opacity = '1';
    confirmBtn.onclick = () => {
      if (type === 'prompt' && inputEl) {
        this.resolvePromise?.(inputEl.value);
      } else {
        this.resolvePromise?.(true);
      }
      this.close();
    };
    buttonContainer.appendChild(confirmBtn);
    }
    this.dialog.appendChild(buttonContainer);
    this.overlay.style.display = 'flex';
    document.body.appendChild(this.overlay);
    inputEl?.focus();
    return new Promise((resolve) => {
      this.resolvePromise = resolve;
    });
  }
  close(): void {
    this.overlay.style.display = 'none';
    this.resolvePromise?.(null);
    this.resolvePromise = undefined;
  }
  setContent(content: string): void {
    this.contentContainer.innerHTML = '';
    this.contentContainer.innerHTML = content;
  }
  destroy(): void {
    this.overlay.remove();
  }
}
