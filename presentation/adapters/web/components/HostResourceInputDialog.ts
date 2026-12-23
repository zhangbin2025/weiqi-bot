import { HostResourceInputController } from './HostResourceInputController';
import type { MiniAppInputRequestOptions } from '../../../../application/mini-app/MiniAppTypes';

export interface HostResourceInputResult {
  text: string;
  files: File[];
  pdfMode: 'text' | 'images';
}

/** 按需弹出的宿主资源输入框；附件读取仍由 ChatInputPreparer 统一完成。 */
export class HostResourceInputDialog {
  private readonly root: HTMLDivElement;
  private readonly pendingFiles: File[] = [];
  private readonly seededFiles: File[] = [];
  private readonly controller: HostResourceInputController;
  private resolveRequest: ((value: HostResourceInputResult | null) => void) | null = null;

  constructor(private readonly host: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'host-resource-input';
    this.root.hidden = true;
    this.root.innerHTML = `
      <div class="host-resource-input__backdrop"></div>
      <section class="host-resource-input__panel" role="dialog" aria-modal="true" aria-label="输入材料">
        <header><strong>输入材料</strong><button type="button" data-action="close" aria-label="关闭">×</button></header>
        <div class="host-resource-input__hint">可以输入文字、粘贴表格，或附加 PDF、图片、CSV / TSV 文件。</div>
        <div class="attach-mode" id="attachMode">
          <label for="pdfMode">PDF 处理方式</label>
          <select id="pdfMode">
            <option value="text" selected>提取文字后发送</option>
            <option value="images">转换为页面图片后发送</option>
          </select>
        </div>
        <div id="attachPreview"></div>
        <div class="host-resource-input__progress" id="attachProgress" role="status" aria-live="polite"></div>
        <textarea id="userInput" rows="3" placeholder="输入内容，或粘贴微信文章链接 / 对阵表……"></textarea>
        <div class="host-resource-input__actions">
          <button type="button" id="attachBtn" class="host-resource-input__attach">📎 附加文件</button>
          <input type="file" id="attachInput" accept="application/pdf,image/png,image/jpeg,image/gif,image/webp,image/bmp,.txt,.csv,.tsv,text/plain,text/csv,text/tab-separated-values" multiple hidden>
          <span></span>
          <button type="button" data-action="cancel" class="host-resource-input__cancel">取消</button>
          <button type="button" data-action="submit" class="host-resource-input__submit">提交材料</button>
        </div>
      </section>`;
    this.controller = new HostResourceInputController({
      getPendingFiles: () => this.pendingFiles,
      isResponding: () => false,
      syncSendState: () => undefined,
    }, this.root);
    this.host.append(this.root);
    this.installStyles();
    this.controller.bindAttachUI();
    const textarea = this.root.querySelector<HTMLTextAreaElement>('#userInput')!;
    textarea.addEventListener('input', () => this.controller.handleInput(textarea));
    textarea.addEventListener('paste', (event) => this.controller.handlePaste(event, textarea));
    this.root.querySelector('[data-action="close"]')?.addEventListener('click', () => this.finish(null));
    this.root.querySelector('[data-action="cancel"]')?.addEventListener('click', () => this.finish(null));
    this.root.querySelector('.host-resource-input__backdrop')?.addEventListener('click', () => this.finish(null));
    this.root.querySelector('[data-action="submit"]')?.addEventListener('click', () => this.submit());
  }

  seedFiles(files: File[]): void { this.seededFiles.push(...files); }

  request(options: MiniAppInputRequestOptions = {}): Promise<HostResourceInputResult | null> {
    if (this.resolveRequest) throw new Error('资源输入窗口已打开');
    this.pendingFiles.length = 0;
    this.pendingFiles.push(...this.seededFiles);
    this.seededFiles.length = 0;
    const fileConfirm = options.mode === 'file-confirm';
    this.root.classList.toggle('host-resource-input--file-confirm', fileConfirm);
    this.root.querySelector<HTMLElement>('header strong')!.textContent = options.title || (fileConfirm ? '发送文件' : '输入材料');
    this.root.querySelector<HTMLElement>('[role="dialog"]')!.setAttribute('aria-label', options.title || (fileConfirm ? '发送文件' : '输入材料'));
    this.root.querySelector<HTMLElement>('[data-action="close"]')!.hidden = fileConfirm;
    this.root.querySelector<HTMLElement>('[data-action="cancel"]')!.textContent = options.cancelText || '取消';
    this.root.querySelector<HTMLElement>('[data-action="submit"]')!.textContent = options.submitText || (fileConfirm ? '发送' : '提交材料');
    const textarea = this.root.querySelector<HTMLTextAreaElement>('#userInput')!;
    const hiddenInConfirm = ['.host-resource-input__hint', '#attachMode', '#userInput', '#attachBtn', '#attachProgress'];
    for (const selector of hiddenInConfirm) {
      const element = this.root.querySelector<HTMLElement>(selector);
      if (element) element.hidden = fileConfirm;
    }
    const preview = this.root.querySelector<HTMLElement>('#attachPreview')!;
    if (fileConfirm) this.renderFileConfirmationPreview(preview);
    else this.controller.renderAttachPreview();
    this.root.querySelector<HTMLButtonElement>('[data-action="submit"]')!.disabled = fileConfirm && this.pendingFiles.length === 0;
    textarea.value = '';
    textarea.style.height = 'auto';
    this.root.hidden = false;
    if (!fileConfirm) textarea.focus();
    return new Promise((resolve) => { this.resolveRequest = resolve; });
  }

  dispose(): void {
    this.finish(null);
    this.root.remove();
  }

  private submit(): void {
    const textarea = this.root.querySelector<HTMLTextAreaElement>('#userInput')!;
    const text = textarea.value.trim();
    if (this.root.classList.contains('host-resource-input--file-confirm') && this.pendingFiles.length === 0) return;
    if (!text && this.pendingFiles.length === 0) return;
    const mode = this.root.querySelector<HTMLSelectElement>('#pdfMode')?.value === 'images' ? 'images' : 'text';
    this.finish({ text, files: [...this.pendingFiles], pdfMode: mode });
  }

  private finish(value: HostResourceInputResult | null): void {
    const resolve = this.resolveRequest;
    this.resolveRequest = null;
    this.root.hidden = true;
    if (resolve) resolve(value);
  }

  private renderFileConfirmationPreview(preview: HTMLElement): void {
    preview.textContent = '';
    preview.style.display = 'flex';
    if (this.pendingFiles.length === 0) {
      preview.textContent = '没有收到可发送的文件。';
      preview.classList.add('host-resource-input__empty');
      return;
    }
    preview.classList.remove('host-resource-input__empty');
    for (const file of this.pendingFiles) {
      const item = document.createElement('div');
      item.className = 'host-resource-input__file';
      const name = document.createElement('strong');
      name.textContent = file.name;
      const size = document.createElement('span');
      size.textContent = this.formatFileSize(file.size);
      item.append(name, size);
      preview.append(item);
    }
  }

  private formatFileSize(bytes: number): string {
    if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  }

  private renderFileConfirmationPreview(preview: HTMLElement): void {
    preview.textContent = '';
    preview.style.display = 'flex';
    if (this.pendingFiles.length === 0) {
      preview.textContent = '没有收到可发送的文件。';
      preview.classList.add('host-resource-input__empty');
      return;
    }
    preview.classList.remove('host-resource-input__empty');
    for (const file of this.pendingFiles) {
      const item = document.createElement('div');
      item.className = 'host-resource-input__file';
      const name = document.createElement('strong');
      name.textContent = file.name;
      const size = document.createElement('span');
      size.textContent = this.formatFileSize(file.size);
      item.append(name, size);
      preview.append(item);
    }
  }

  private formatFileSize(bytes: number): string {
    if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  }

  private installStyles(): void {
    const style = document.createElement('style');
    style.textContent = `
      .host-resource-input[hidden] { display:none; }
      .host-resource-input { position:fixed; z-index:2147482000; inset:0; display:flex; align-items:flex-end; justify-content:center; font-family:system-ui,sans-serif; }
      .host-resource-input__backdrop { position:absolute; inset:0; background:rgba(15,18,30,.38); }
      .host-resource-input__panel { position:relative; width:min(760px,100%); max-height:85dvh; overflow:auto; box-sizing:border-box; padding:16px; padding-bottom:max(16px,env(safe-area-inset-bottom)); border-radius:18px 18px 0 0; background:#fff; color:#252538; box-shadow:0 -8px 32px #0002; }
      .host-resource-input__panel header,.host-resource-input__actions { display:flex; align-items:center; gap:9px; }
      .host-resource-input__panel header { justify-content:space-between; margin-bottom:10px; }
      .host-resource-input__panel header button { border:0; background:transparent; color:#666; font-size:24px; cursor:pointer; }
      .host-resource-input__hint { color:#777; font-size:12px; line-height:1.5; margin-bottom:10px; }
      .host-resource-input__panel textarea { display:block; width:100%; min-height:84px; max-height:180px; resize:vertical; box-sizing:border-box; padding:11px 12px; border:1px solid #dedde7; border-radius:10px; outline:none; color:#242438; background:#fff; font:14px/1.5 system-ui,sans-serif; }
      .host-resource-input__panel textarea:focus { border-color:#7669d4; }
      .host-resource-input__actions { margin-top:12px; }
      .host-resource-input__actions span { flex:1; }
      .host-resource-input__actions button { min-height:38px; padding:8px 12px; border:0; border-radius:9px; font:13px system-ui,sans-serif; cursor:pointer; }
      .host-resource-input__attach,.host-resource-input__cancel { background:#f1f0f8; color:#5146a8; }
      .host-resource-input__submit { background:#6558c8; color:white; }
      .host-resource-input .attach-mode { display:none; align-items:center; gap:8px; padding:4px 0 8px; color:#666; font-size:12px; }
      .host-resource-input .attach-mode select { padding:3px 6px; border:1px solid #dedde7; border-radius:6px; background:white; color:#333; font-size:12px; }
      .host-resource-input #attachPreview { display:none; flex-wrap:wrap; gap:6px; padding:2px 0 8px; }
      .host-resource-input .attach-chip { display:inline-flex; align-items:center; gap:6px; max-width:100%; padding:4px 8px; border-radius:999px; background:#f3f2ff; border:1px solid #d9d6f5; font-size:12px; color:#4a466e; }
      .host-resource-input .attach-chip__name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .host-resource-input .attach-chip__x { border:0; background:transparent; color:#8a86b5; font-size:14px; cursor:pointer; }
      .host-resource-input__progress { display:none; padding:4px 0; color:#667eea; font-size:12px; }
      .host-resource-input--file-confirm .host-resource-input__panel { max-height:60dvh; }
      .host-resource-input--file-confirm .host-resource-input__hint, .host-resource-input--file-confirm #attachMode, .host-resource-input--file-confirm #userInput, .host-resource-input--file-confirm #attachBtn, .host-resource-input--file-confirm #attachProgress, .host-resource-input--file-confirm [data-action="close"] { display:none !important; }
      .host-resource-input--file-confirm #attachPreview { display:flex; flex-direction:column; gap:8px; padding:8px 0 14px; }
      .host-resource-input__file { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px; border:1px solid #dedde7; border-radius:10px; background:#f8f7fc; font-size:13px; }
      .host-resource-input__file strong { min-width:0; overflow-wrap:anywhere; }
      .host-resource-input__file span { flex:none; color:#777; font-size:12px; }
      .host-resource-input__empty { color:#777; font-size:13px; }
      .host-resource-input__submit:disabled { opacity:.45; cursor:not-allowed; }\n      .host-resource-input--file-confirm .host-resource-input__panel { max-height:60dvh; }\n      .host-resource-input--file-confirm #attachPreview { display:flex; flex-direction:column; gap:8px; padding:8px 0 14px; }\n      .host-resource-input__file { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px; border:1px solid #dedde7; border-radius:10px; background:#f8f7fc; font-size:13px; }\n      .host-resource-input__file strong { min-width:0; overflow-wrap:anywhere; }\n      .host-resource-input__file span { flex:none; color:#777; font-size:12px; }\n      .host-resource-input__empty { color:#777; font-size:13px; }\n      .host-resource-input__submit:disabled { opacity:.45; cursor:not-allowed; }
    `;
    this.root.append(style);
  }
}
