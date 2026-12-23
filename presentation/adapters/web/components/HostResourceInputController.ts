/** 宿主通用资源输入行为：Chat 与小程序共用文件选择、粘贴识别和附件预览。 */
import { detectPastedTableFormat, LARGE_INPUT_TEXT_THRESHOLD } from '../../../../application/chat/ResourceInputPolicy';

export interface HostResourceFileInput {
  name: string;
  type: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface HostResourceInputControllerDeps {
  getPendingFiles(): HostResourceFileInput[];
  isResponding(): boolean;
  syncSendState(responding: boolean): void;
}

/**
 * 只管理输入材料，不负责聊天历史、消息渲染或 LLM 执行。
 * DOM 使用宿主输入组件约定的稳定 id；Chat 和 MiniAppPage 均可挂载同一份输入模板。
 */
export class HostResourceInputController {
  private readonly boundButtons = new WeakSet<HTMLButtonElement>();
  private readonly boundInputs = new WeakSet<HTMLInputElement>();

  constructor(
    private readonly deps: HostResourceInputControllerDeps,
    private readonly root: ParentNode = document,
  ) {}

  bindAttachUI(): void {
    // 必须在所属容器内查找，不能用 document 全局 ID 查找：
    // Chat 页面与按需弹出的资源输入框会复用相同的控件 ID。
    const attachBtn = this.root.querySelector<HTMLButtonElement>('#attachBtn');
    const attachInput = this.root.querySelector<HTMLInputElement>('#attachInput');
    if (!attachBtn || !attachInput) return;

    if (!this.boundButtons.has(attachBtn)) {
      attachBtn.addEventListener('click', () => attachInput.click());
      this.boundButtons.add(attachBtn);
    }
    if (!this.boundInputs.has(attachInput)) {
      attachInput.addEventListener('change', () => {
        // 先固定 FileList 快照，再清空 input；后续状态更新不依赖原生控件。
        const selectedFiles = Array.from(attachInput.files ?? []);
        if (selectedFiles.length === 0) return;
        this.deps.getPendingFiles().push(...selectedFiles);
        // 允许连续选同一个文件：清空 input 的 value
        attachInput.value = '';
        this.renderAttachPreview();
      });
      this.boundInputs.add(attachInput);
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
    this.deps.syncSendState(Boolean(this.deps.isResponding()));
    if (Array.from(input.value).length <= LARGE_INPUT_TEXT_THRESHOLD) return;
    const content = input.value;
    input.value = '';
    this.deps.getPendingFiles().push(new File([content], '输入内容.txt', { type: 'text/plain;charset=utf-8' }));
    this.renderAttachPreview();
    this.autoResize(input);
    this.deps.syncSendState(Boolean(this.deps.isResponding()));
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
    const root = this.root.querySelector<HTMLElement>('#attachPreview');
    const mode = this.root.querySelector<HTMLElement>('#attachMode');
    const btn = this.root.querySelector<HTMLElement>('#attachBtn');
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
