import { saveExternalFileHandoff } from '../../../../../application/chat/ExternalFileHandoff';
import type { MiniAppStore } from '../../../../../application/mini-app/MiniAppStore';
type FileOpenQueueEntry =
  | { type: 'chunk'; index: number; total: number; chunk: string }
  | { type: 'complete'; name: string; mimeType: string };

type FileOpenWindow = Window & {
  __weiqiExternalFileReady?: boolean;
  __weiqiExternalFileQueue?: FileOpenQueueEntry[];
  __weiqiExternalFileChunk?: (index: number, total: number, chunk: string) => void;
  __weiqiExternalFileComplete?: (name: string, mimeType: string) => void;
};
export class FileOpenPage {
  private file: File | null = null;
  private fileKey: string | null = null;
  private chunks: string[] = [];
  private expectedChunks = 0;
  constructor(private readonly root: HTMLElement, private readonly miniApps: MiniAppStore) {}
  async init(): Promise<void> {
    this.renderWaiting();
    const host = window as FileOpenWindow;
    const queued = host.__weiqiExternalFileQueue ?? [];
    host.__weiqiExternalFileChunk = (index, total, chunk) => {
      if (!Number.isInteger(index) || index < 0 || !Number.isInteger(total) || total < 1 || index >= total) return;
      if (this.expectedChunks !== total) { this.expectedChunks = total; this.chunks = new Array(total); }
      this.chunks[index] = chunk;
    };
    host.__weiqiExternalFileComplete = (name, mimeType) => { void this.finishReceive(name, mimeType); };
    host.__weiqiExternalFileQueue = [];
    for (const item of queued) {
      if (item.type === 'chunk') host.__weiqiExternalFileChunk(item.index, item.total, item.chunk);
      else host.__weiqiExternalFileComplete(item.name, item.mimeType);
    }
    host.__weiqiExternalFileReady = true;
  }
  private async finishReceive(name: string, mimeType: string): Promise<void> {
    try {
      if (!this.expectedChunks || Array.from(this.chunks).some((chunk) => typeof chunk !== 'string')) throw new Error('文件传输不完整，请重新打开文件');
      const binary = atob(this.chunks.join(''));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      this.file = new File([bytes], name || '未命名文件', { type: mimeType || 'application/octet-stream' });
      this.fileKey = await saveExternalFileHandoff(this.file);
      this.chunks = []; this.expectedChunks = 0;
      await this.renderChoices();
    } catch (error) { this.renderError(error instanceof Error ? error.message : String(error)); }
  }
  private async renderChoices(): Promise<void> {
    const file = this.file, key = this.fileKey;
    if (!file || !key) return;
    this.root.replaceChildren();
    const shell = this.element('main', 'file-open');
    const header = this.element('header', 'file-open__header');
    header.append(this.element('div', 'file-open__eyebrow', 'WEIQI · FILE OPEN'));
    header.append(this.element('h1', '', '选择打开方式'), this.element('p', '', '选择一个功能继续处理这个文件。'));
    const summary = this.element('section', 'file-open__file');
    summary.append(this.element('div', 'file-open__file-icon', this.fileIcon(file)));
    const details = this.element('div', 'file-open__file-details');
    details.append(this.element('strong', '', file.name), this.element('span', '', `${file.type || '未知格式'} · ${this.formatSize(file.size)}`));
    summary.append(details); shell.append(header, summary);
    const choices = this.element('section', 'file-open__choices');
    choices.append(this.choice('chat', 'Chat', '让 AI 阅读、理解和分析文件', () => { window.location.href = `/assistant/chat.html?externalFileKey=${encodeURIComponent(key)}`; }));
    if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
      choices.append(this.choice('event', '赛事导入', '识别 PDF 对阵表并导入赛事', () => { window.location.href = `/event/index.html?externalFileKey=${encodeURIComponent(key)}`; }));
    }
    const format = this.fileFormat(file);
    const apps = format === 'unsupported' ? [] : (await this.miniApps.list()).filter((app) => app.fileInput?.formats.includes(format) || app.fileInput?.formats.includes('*'));
    for (const app of apps) choices.append(this.choice('app', app.name, app.description || '使用小程序处理文件', () => {
      window.location.href = `/mini-app/index.html?id=${encodeURIComponent(app.id)}&externalFileKey=${encodeURIComponent(key)}`;
    }));
    if (!apps.length) choices.append(this.element('p', 'file-open__empty', '没有已安装且支持此文件格式的小程序。'));
    shell.append(choices); this.root.replaceChildren(shell);
  }
  private choice(kind: string, title: string, description: string, onClick: () => void): HTMLButtonElement {
    const button = this.element('button', 'file-open__choice') as HTMLButtonElement; button.type = 'button';
    const glyph = this.element('span', 'file-open__choice-icon', kind === 'chat' ? '✦' : kind === 'event' ? '♜' : '▦');
    const body = this.element('span', 'file-open__choice-body');
    body.append(this.element('strong', '', title), this.element('small', '', description));
    button.append(glyph, body, this.element('span', 'file-open__arrow', '›')); button.addEventListener('click', onClick); return button;
  }
  private renderWaiting(): void { this.root.innerHTML = '<main class="file-open file-open--waiting"><h1>正在接收文件…</h1><p>请稍候，正在准备文件内容。</p></main>'; }
  private renderError(message: string): void {
    this.root.replaceChildren(); const shell = this.element('main', 'file-open file-open--waiting');
    shell.append(this.element('h1', '', '文件接收失败'), this.element('p', '', message)); this.root.append(shell);
  }
  private fileFormat(file: File): 'pdf' | 'image' | 'text' | 'unsupported' {
    const name = file.name.toLowerCase();
    const type = file.type.toLowerCase();
    if (type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf';
    if (type.startsWith('image/') || ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'].some((ext) => name.endsWith(ext))) return 'image';
    if (type.startsWith('text/') || ['.txt', '.csv', '.tsv'].some((ext) => name.endsWith(ext))) return 'text';
    return 'unsupported';
  }
  private fileIcon(file: File): string {
    if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') return 'PDF';
    if (/image\//i.test(file.type)) return 'IMG';
    if (/\.sgf$/i.test(file.name)) return 'SGF'; return 'FILE';
  }
  private formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`; if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }
  private element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag); if (className) node.className = className; if (text) node.textContent = text; return node;
  }
}
