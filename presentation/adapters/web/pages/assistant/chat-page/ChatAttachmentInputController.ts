/**
 * ChatPage 的附件输入与待发送附件预览。
 * 仅通过窄依赖访问页面附件队列和发送状态，不持有 ChatPage。
 */
import type { LocalFileInput } from '../../../../../../application/chat/ChatUseCase';
import { detectPastedTableFormat, LARGE_INPUT_TEXT_THRESHOLD } from './ChatPageUtils';

export interface ChatAttachmentInputDeps {
  getPendingFiles: () => LocalFileInput[];
  isResponding: () => boolean;
  syncAddMessageBtnIcon: (responding: boolean) => void;
}

export class ChatAttachmentInputController {
  constructor(private readonly deps: ChatAttachmentInputDeps) {}

  bindAttachUI(): void {
    const attachBtn = document.getElementById('attachBtn') as HTMLButtonElement | null;
    const attachInput = document.getElementById('attachInput') as HTMLInputElement | null;
    if (attachBtn && attachInput) {
      attachBtn.onclick = () => attachInput.click();
      attachInput.onchange = () => {
        if (attachInput.files) {
          for (const file of Array.from(attachInput.files)) this.deps.getPendingFiles().push(file);
        }
        // 允许连续选同一个文件：清空 input 的 value
        attachInput.value = '';
        this.renderAttachPreview();
      };
    }
  }

  /** 大段粘贴内容直接转附件；CSV/TSV 表格无论长度都转为表格附件。 */
  handlePaste(event: ClipboardEvent, input: HTMLTextAreaElement): void {
    const pasted = event.clipboardData?.getData('text/plain');
    if (!pasted) return;
    const tableFormat = detectPastedTableFormat(pasted);
    if (!tableFormat && Array.from(pasted).length <= LARGE_INPUT_TEXT_THRESHOLD) return;
    event.preventDefault();
    const extension = tableFormat ?? 'txt';
    const mimeType = tableFormat === 'csv' ? 'text/csv;charset=utf-8'
      : tableFormat === 'tsv' ? 'text/tab-separated-values;charset=utf-8'
        : 'text/plain;charset=utf-8';
    const filename = tableFormat ? `粘贴表格.${extension}` : '粘贴内容.txt';
    this.deps.getPendingFiles().push(new File([pasted], filename, { type: mimeType }));
    this.renderAttachPreview();
    this.autoResize(input);
  }

  /** 手动输入的兜底：超过阈值后整段移入 TXT 附件，不截断、不丢字符。 */
  handleInput(input: HTMLTextAreaElement): void {
    this.autoResize(input);
    this.deps.syncAddMessageBtnIcon(Boolean(this.deps.isResponding()));
    if (Array.from(input.value).length <= LARGE_INPUT_TEXT_THRESHOLD) return;
    const content = input.value;
    input.value = '';
    this.deps.getPendingFiles().push(new File([content], '输入内容.txt', { type: 'text/plain;charset=utf-8' }));
    this.renderAttachPreview();
    this.autoResize(input);
    this.deps.syncAddMessageBtnIcon(Boolean(this.deps.isResponding()));
  }

  autoResize(input: HTMLTextAreaElement): void {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 120) + 'px';
  }

  /** 是否 PDF：用于附件预览图标与页数转换分流。 */
  isPdfFile(file: { name: string; type: string }): boolean {
    return /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
  }

  /** 附件预览：只显示文件名，绝不把 base64 / 文件内容拼进 DOM */
  renderAttachPreview(): void {
    const root = document.getElementById('attachPreview');
    const mode = document.getElementById('attachMode');
    const btn = document.getElementById('attachBtn');
    if (!root) return;
    root.textContent = '';
    const has = this.deps.getPendingFiles().length > 0;
    const hasPdf = this.deps.getPendingFiles().some((f) => this.isPdfFile(f));
    root.style.display = has ? 'flex' : 'none';
    if (mode) mode.style.display = hasPdf ? 'flex' : 'none';
    btn?.classList.toggle('attach-btn--on', has);
    this.deps.getPendingFiles().forEach((file, index) => {
      const chip = document.createElement('span');
      chip.className = 'attach-chip';
      const name = document.createElement('span');
      name.className = 'attach-chip__name';
      const lowerName = file.name.toLowerCase();
      const icon = this.isPdfFile(file) || /\.(?:txt|csv|tsv)$/.test(lowerName)
        ? (/\.csv$/.test(lowerName) || /\.tsv$/.test(lowerName) ? '📊' : '📄')
        : '🖼️';
      name.textContent = `${icon} ${file.name}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'attach-chip__x';
      remove.title = '移除';
      remove.setAttribute('aria-label', `移除 ${file.name}`);
      remove.textContent = '×';
      remove.addEventListener('click', () => {
        this.deps.getPendingFiles().splice(index, 1);
        this.renderAttachPreview();
      });
      chip.append(name, remove);
      root.append(chip);
    });
  }

}
