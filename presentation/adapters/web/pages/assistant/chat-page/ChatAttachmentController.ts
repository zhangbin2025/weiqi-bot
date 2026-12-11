/**
 * ChatPage 的附件输入与待发送附件预览。
 * 仅通过窄依赖访问页面附件队列和发送状态，不持有 ChatPage。
 */
import type { LocalFileInput } from '../../../../../../application/chat/ChatUseCase';
import { detectPastedTableFormat, LARGE_INPUT_TEXT_THRESHOLD } from './ChatPageUtils';
import { describeAttachment, type ChatAttachment } from '../../../../../../application/chat/ChatAttachment';
import { isChatAttachmentRef, type ChatAttachmentEntry } from '../../../../../../application/chat/ChatAttachmentStore';
import type { AssistantRenderer } from '../AssistantRenderer';
import type { WebFileExporter } from '../../../../../../infrastructure/utils/export/WebFileExporter';

export interface ChatAttachmentControllerDeps {
  renderer: AssistantRenderer;
  exporter: WebFileExporter;
  getPendingFiles: () => LocalFileInput[];
  isResponding: () => boolean;
  syncAddMessageBtnIcon: (responding: boolean) => void;
}

export class ChatAttachmentController {
  constructor(private readonly deps: ChatAttachmentControllerDeps) {}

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


  renderMessageAttachments(bubble: HTMLElement, entries: ChatAttachmentEntry[]): void {
    bubble.querySelector('.msg-attachments')?.remove();
    const holder = document.createElement('div');
    holder.className = 'msg-attachments';
    // 附件消息与普通消息使用同一可用宽度，避免图片卡片被固定 220px 限窄。
    // 有附件时让消息 body 撑满消息内容区，附件网格随之等宽；最多两列。
    const messageBody = bubble.querySelector<HTMLElement>('.message-body');
    if (messageBody) messageBody.style.width = '100%';
    holder.style.width = '100%';
    holder.style.gridTemplateColumns = `repeat(${Math.min(entries.length, 2)}, minmax(0, 1fr))`;
    for (const entry of entries) {
      if (isChatAttachmentRef(entry)) {
        const fallback = document.createElement('span');
        fallback.className = 'msg-attachment';
        fallback.textContent = describeAttachment(entry);
        holder.append(fallback);
        continue;
      }
      const attachment = entry as ChatAttachment;
      const card = document.createElement('div');
      card.className = `msg-attachment-card msg-attachment-card--${attachment.kind}`;
      const previewUrl = attachment.kind === 'image'
        ? attachment.dataUri
        : attachment.kind === 'pdf-native'
          ? attachment.dataUri
          : attachment.kind === 'pdf-images'
            ? attachment.originalDataUri
          : attachment.kind === 'file'
            ? URL.createObjectURL(attachment.blob)
            : attachment.kind === 'text-file'
              ? URL.createObjectURL(new Blob([attachment.text], { type: attachment.mimeType }))
              : attachment.originalDataUri;
      const downloadBlob = attachment.kind === 'file'
        ? attachment.blob
        : attachment.kind === 'text-file'
          ? new Blob([attachment.text], { type: attachment.mimeType })
          : attachment.kind === 'pdf-text' && !attachment.originalDataUri
            ? new Blob([attachment.text], { type: 'text/plain;charset=utf-8' })
            : undefined;
      const downloadUrl = previewUrl ?? (downloadBlob ? URL.createObjectURL(downloadBlob) : '');
      const downloadName = attachment.kind === 'pdf-text' && !attachment.originalDataUri
        ? `${attachment.label.replace(/\.pdf$/i, '')}.txt`
        : attachment.label;

      if (attachment.kind === 'image' && previewUrl) {
        const preview = document.createElement('button');
        preview.type = 'button';
        preview.className = 'msg-attachment-preview';
        preview.title = `放大查看图片：${attachment.label}`;
        preview.setAttribute('aria-label', `放大查看图片：${attachment.label}`);
        const image = document.createElement('img');
        image.src = previewUrl;
        image.alt = attachment.label;
        image.loading = 'lazy';
        preview.append(image);
        preview.addEventListener('click', () => this.openImagePreview(previewUrl, attachment.label));
        card.append(preview);
      } else if (attachment.kind !== 'image') {
        const filename = document.createElement('div');
        filename.className = 'msg-attachment-file-name';
        filename.textContent = attachment.label;
        card.append(filename);
        if (attachment.kind === 'file' && attachment.characters !== undefined) {
          const metadata = document.createElement('div');
          metadata.className = 'msg-attachment-meta';
          metadata.textContent = `${attachment.characters.toLocaleString('zh-CN')} 字`;
          card.append(metadata);
        }
      }

      const actions = document.createElement('div');
      actions.className = 'msg-attachment-actions';
      if (attachment.kind === 'file'
        && (attachment.mimeType === 'text/markdown' || /\.md$/i.test(attachment.label))) {
        const preview = document.createElement('button');
        preview.type = 'button';
        preview.className = 'msg-attachment-download';
        preview.textContent = '预览';
        preview.setAttribute('aria-label', `预览 ${attachment.label}`);
        preview.addEventListener('click', () => this.deps.renderer.previewFile?.(attachment.blob, attachment.label));
        actions.append(preview);
      }
      if (attachment.kind === 'image' || attachment.kind === 'pdf-images') {
        const name = document.createElement('span');
        name.className = 'msg-attachment-name';
        name.textContent = attachment.kind === 'pdf-images'
          ? `${describeAttachment(attachment)} · 已转换 ${attachment.pages.length} 页并提交模型`
          : `${describeAttachment(attachment)} · 已提交给模型`;
        actions.append(name);
      }
      if (attachment.sourceUrl) {
        const source = document.createElement('a');
        source.className = 'msg-attachment-download';
        source.href = attachment.sourceUrl;
        source.target = '_blank';
        source.rel = 'noopener noreferrer';
        source.textContent = '来源';
        source.title = attachment.sourceUrl;
        actions.append(source);
      }
      if (downloadUrl) {
        const download = document.createElement('a');
        download.className = 'msg-attachment-download';
        download.href = downloadUrl;
        download.download = downloadName;
        download.textContent = attachment.kind === 'pdf-text' && !attachment.originalDataUri ? '下载文字' : '下载';
        download.setAttribute('aria-label', `下载 ${downloadName}`);
        // App 内必须走与「导出会话」相同的 file:save → SAF 桥接。
        // GeckoView 的通用外部下载回调无法用 DownloadManager 保存 data: URI。
        download.addEventListener('click', (event) => {
          event.preventDefault();
          void this.downloadAttachment(downloadUrl, downloadBlob, downloadName);
        });
        actions.append(download);
      }
      card.append(actions);
      holder.append(card);
    }
    if (holder.childElementCount) {
      const body = bubble.querySelector('.message-body') ?? bubble;
      body.append(holder);
    }
  }

  /** 附件下载统一交给文件导出器：Web 使用浏览器下载，Android App 使用原生 SAF 保存。 */
  async downloadAttachment(url: string, blob: Blob | undefined, filename: string): Promise<void> {
    try {
      // 已有 Blob（生成文件/文本附件）直接传递，避免经 object URL 再复制一次。
      // data: URL（图片/PDF）和历史 blob: URL 则由 Fetch API 解码为 Blob。
      const data = blob ?? await (async () => {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`读取附件失败（HTTP ${response.status}）`);
        return response.blob();
      })();
      const result = await this.deps.exporter.exportBlob(data, filename);
      if (!result.success) {
        await this.deps.renderer.renderMessage(`附件下载失败：${result.error ?? '未知错误'}`, false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '未知错误';
      await this.deps.renderer.renderMessage(`附件下载失败：${message}`, false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false);
    }
  }

  /** 在当前聊天页面内预览图片，避免浏览器阻止顶层 data: URL 导航。 */
  openImagePreview(src: string, label: string): void {
    document.querySelector('.chat-image-lightbox')?.remove();
    const overlay = document.createElement('div');
    overlay.className = 'chat-image-lightbox';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', `图片预览：${label}`);

    const toolbar = document.createElement('div');
    toolbar.className = 'chat-image-lightbox-toolbar';
    const filename = document.createElement('span');
    filename.className = 'chat-image-lightbox-filename';
    filename.textContent = label;
    const zoomOut = document.createElement('button');
    zoomOut.type = 'button';
    zoomOut.className = 'chat-image-lightbox-control';
    zoomOut.textContent = '−';
    zoomOut.setAttribute('aria-label', '缩小图片');
    const zoomLabel = document.createElement('span');
    zoomLabel.className = 'chat-image-lightbox-zoom';
    const zoomIn = document.createElement('button');
    zoomIn.type = 'button';
    zoomIn.className = 'chat-image-lightbox-control';
    zoomIn.textContent = '+';
    zoomIn.setAttribute('aria-label', '放大图片');
    const resetZoom = document.createElement('button');
    resetZoom.type = 'button';
    resetZoom.className = 'chat-image-lightbox-control';
    resetZoom.textContent = '适应窗口';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'chat-image-lightbox-close';
    close.textContent = '关闭';
    close.setAttribute('aria-label', '关闭图片预览');
    const controls = document.createElement('div');
    controls.className = 'chat-image-lightbox-controls';
    controls.append(zoomOut, zoomLabel, zoomIn, resetZoom, close);
    toolbar.append(filename, controls);

    const stage = document.createElement('div');
    stage.className = 'chat-image-lightbox-stage';
    const image = document.createElement('img');
    image.className = 'chat-image-lightbox-image';
    image.src = src;
    image.alt = label;
    image.draggable = false;
    stage.append(image);
    overlay.append(toolbar, stage);

    document.body.append(overlay);

    let zoom = 1;
    let panX = 0;
    let panY = 0;
    let dragging = false;
    let dragX = 0;
    let dragY = 0;
    const pointers = new Map<number, { x: number; y: number }>();
    let pinchStartDistance = 0;
    let pinchStartZoom = 1;
    let pinchStartMidpoint = { x: 0, y: 0 };
    let pinchStartPan = { x: 0, y: 0 };
    const fitImage = () => {
      if (!image.naturalWidth || !image.naturalHeight) return;
      const availableWidth = Math.max(1, stage.clientWidth);
      const availableHeight = Math.max(1, stage.clientHeight);
      const fit = Math.min(availableWidth / image.naturalWidth, availableHeight / image.naturalHeight, 1);
      image.style.width = `${image.naturalWidth * fit}px`;
      image.style.height = `${image.naturalHeight * fit}px`;
    };
    const renderZoom = () => {
      image.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
      image.style.cursor = zoom > 1 ? (dragging ? 'grabbing' : 'grab') : 'default';
      zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
      zoomOut.disabled = zoom <= 1;
      zoomIn.disabled = zoom >= 5;
    };
    const changeZoom = (next: number) => {
      zoom = Math.max(1, Math.min(5, next));
      if (zoom === 1) panX = panY = 0;
      renderZoom();
    };
    image.addEventListener('load', () => { fitImage(); renderZoom(); });
    if (image.complete) fitImage();
    zoomOut.addEventListener('click', () => changeZoom(zoom - 0.25));
    zoomIn.addEventListener('click', () => changeZoom(zoom + 0.25));
    resetZoom.addEventListener('click', () => changeZoom(1));
    stage.addEventListener('click', (event) => {
      if (event.target === stage) closePreview();
    });
    stage.addEventListener('wheel', (event) => {
      event.preventDefault();
      changeZoom(zoom + (event.deltaY < 0 ? 0.2 : -0.2));
    }, { passive: false });
    const pointerDistance = () => {
      const points = [...pointers.values()];
      return Math.hypot(points[0]!.x - points[1]!.x, points[0]!.y - points[1]!.y);
    };
    const pointerMidpoint = () => {
      const points = [...pointers.values()];
      return { x: (points[0]!.x + points[1]!.x) / 2, y: (points[0]!.y + points[1]!.y) / 2 };
    };
    stage.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      stage.setPointerCapture(event.pointerId);
      if (pointers.size === 2) {
        dragging = false;
        pinchStartDistance = Math.max(1, pointerDistance());
        pinchStartZoom = zoom;
        pinchStartMidpoint = pointerMidpoint();
        pinchStartPan = { x: panX, y: panY };
      } else if (pointers.size === 1 && zoom > 1) {
        dragging = true;
        dragX = event.clientX - panX;
        dragY = event.clientY - panY;
      }
      renderZoom();
    });
    stage.addEventListener('pointermove', (event) => {
      if (!pointers.has(event.pointerId)) return;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size >= 2) {
        const midpoint = pointerMidpoint();
        zoom = Math.max(1, Math.min(5, pinchStartZoom * pointerDistance() / pinchStartDistance));
        panX = pinchStartPan.x + midpoint.x - pinchStartMidpoint.x;
        panY = pinchStartPan.y + midpoint.y - pinchStartMidpoint.y;
        if (zoom === 1) panX = panY = 0;
      } else if (dragging) {
        panX = event.clientX - dragX;
        panY = event.clientY - dragY;
      }
      renderZoom();
    });
    const stopDragging = (event: PointerEvent) => {
      pointers.delete(event.pointerId);
      dragging = false;
      if (pointers.size === 1 && zoom > 1) {
        const remaining = [...pointers.values()][0]!;
        dragX = remaining.x - panX;
        dragY = remaining.y - panY;
        dragging = true;
      }
      renderZoom();
    };
    stage.addEventListener('pointerup', stopDragging);
    stage.addEventListener('pointercancel', stopDragging);
    renderZoom();

    const closePreview = () => {
      overlay.remove();
      document.removeEventListener('keydown', onKeyDown);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closePreview();
      else if (event.key === '+' || event.key === '=') changeZoom(zoom + 0.25);
      else if (event.key === '-') changeZoom(zoom - 0.25);
      else if (event.key === '0') changeZoom(1);
    };
    close.addEventListener('click', closePreview);
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) closePreview();
    });
    document.addEventListener('keydown', onKeyDown);
    close.focus();
  }

  /**
   * 从功能助手转交的未知棋谱 URL：固定使用 chat 角色并创建独立新会话。
   * 保留用户原先的默认角色偏好，只把本次会话锁定为 chat。
   */

}
