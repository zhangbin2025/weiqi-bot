/**
 * 助手消息附件卡片、下载与 Markdown 预览
 * @module presentation/adapters/web/pages/assistant/MessageAttachmentRenderer
 */
import type { ChatAttachment } from '../../../../../application/chat/ChatAttachment';

export class MessageAttachmentRenderer {
  private downloadHandler?: (blob: Blob, filename: string) => Promise<void> | void;

  constructor(
    private readonly renderMarkdown: (container: HTMLElement, markdown: string, useTypewriter: boolean) => Promise<void>,
    private readonly beautifyContent: (container: HTMLElement) => void,
  ) {}

  setDownloadHandler(handler: (blob: Blob, filename: string) => Promise<void> | void): void {
    this.downloadHandler = handler;
  }

  previewFile(blob: Blob, filename: string): void {
    const dialog = document.createElement('dialog');
    dialog.className = 'msg-file-preview-dialog chat-markdown-preview-dialog';
    dialog.setAttribute('aria-label', `Markdown 预览：${filename}`);

    const header = document.createElement('div');
    header.className = 'chat-markdown-preview-toolbar';
    const title = document.createElement('span');
    title.className = 'chat-markdown-preview-filename';
    title.textContent = filename;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'chat-image-lightbox-close';
    close.textContent = '关闭';
    close.addEventListener('click', () => dialog.close());
    header.append(title, close);

    const content = document.createElement('div');
    content.className = 'chat-markdown-preview-stage';
    const markdownContent = document.createElement('div');
    markdownContent.className = 'chat-markdown-preview-content';
    content.append(markdownContent);
    dialog.append(header, content);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();

    void blob.text().then(async (markdown) => {
      if (!dialog.isConnected) return;
      // 文件内容来自模型输出；预览时将原始 HTML 视为文本，避免执行嵌入标签。
      await this.renderMarkdown(markdownContent, markdown.replace(/</g, '&lt;'), false);
      this.beautifyContent(markdownContent);
    }).catch(() => {
      content.textContent = '文件预览失败，请下载后查看。';
    });
  }

  private appendAttachments(bubble: HTMLElement | null, attachments: ChatAttachment[]): void {
    if (!bubble || !bubble.classList.contains('assistant') || attachments.length === 0) return;
    bubble.querySelector('.msg-attachments')?.remove();
    const holder = document.createElement('div');
    holder.className = 'msg-attachments';
    holder.style.width = '100%';
    const body = bubble.querySelector<HTMLElement>('.message-body');
    if (body) body.style.width = '100%';
    for (const attachment of attachments) {
      if (attachment.kind !== 'file') continue;
      const card = document.createElement('div');
      card.className = 'msg-attachment-card msg-attachment-card--file';
      const filename = document.createElement('div');
      filename.className = 'msg-attachment-file-name';
      filename.textContent = attachment.label;
      card.append(filename);
      if (attachment.characters !== undefined) {
        const metadata = document.createElement('div');
        metadata.className = 'msg-attachment-meta';
        metadata.textContent = `${attachment.characters.toLocaleString('zh-CN')} 字`;
        card.append(metadata);
      }
      const actions = document.createElement('div');
      actions.className = 'msg-attachment-actions';
      if (attachment.mimeType === 'text/markdown' || /\.md$/i.test(attachment.label)) {
        const preview = document.createElement('button');
        preview.type = 'button';
        preview.className = 'msg-attachment-download';
        preview.textContent = '预览';
        preview.setAttribute('aria-label', `预览 ${attachment.label}`);
        preview.addEventListener('click', () => this.previewFile(attachment.blob, attachment.label));
        actions.append(preview);
      }
      const download = document.createElement('a');
      const url = URL.createObjectURL(attachment.blob);
      download.className = 'msg-attachment-download';
      download.href = url;
      download.download = attachment.label;
      download.textContent = '下载';
      download.setAttribute('aria-label', `下载 ${attachment.label}`);
      if (this.downloadHandler) {
        download.addEventListener('click', (event) => {
          event.preventDefault();
          void this.downloadHandler?.(attachment.blob, attachment.label);
        });
      }
      actions.append(download);
      card.append(actions);
      holder.append(card);
    }
    if (holder.childElementCount) (body ?? bubble).append(holder);
  }
}
