import { MessageContentRenderer } from '../pages/assistant/MessageContentRenderer';

export interface HostMarkdownOutputRequest {
  title?: string;
  subtitle?: string;
  markdown: string;
}

/** 小程序输出弹层：Markdown 正文复用 Chat 的渲染器与样式。 */
export class HostMarkdownOutputDialog {
  private readonly root: HTMLDivElement;
  private readonly title: HTMLElement;
  private readonly subtitle: HTMLElement;
  private readonly content: HTMLElement;
  private readonly markdownRenderer = new MessageContentRenderer(() => {});
  private readonly onKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && !this.root.hidden) this.hide();
  };

  constructor(host: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'host-markdown-output';
    this.root.hidden = true;
    const backdrop = document.createElement('button');
    backdrop.className = 'host-markdown-output__backdrop';
    backdrop.type = 'button';
    backdrop.setAttribute('aria-label', '关闭');
    backdrop.addEventListener('click', () => this.hide());
    const panel = document.createElement('section');
    panel.className = 'host-markdown-output__panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    const header = document.createElement('header');
    header.className = 'host-markdown-output__header';
    const heading = document.createElement('div');
    heading.className = 'host-markdown-output__heading';
    this.title = document.createElement('strong');
    this.subtitle = document.createElement('p');
    this.subtitle.className = 'host-markdown-output__subtitle';
    heading.append(this.title, this.subtitle);
    const close = document.createElement('button');
    close.className = 'host-markdown-output__close';
    close.type = 'button';
    close.textContent = '关闭';
    close.addEventListener('click', () => this.hide());
    header.append(heading, close);
    this.content = document.createElement('article');
    this.content.className = 'host-markdown-output__content';
    this.content.setAttribute('aria-live', 'polite');
    panel.append(header, this.content);
    this.root.append(backdrop, panel);
    host.append(this.root);
    document.addEventListener('keydown', this.onKeydown);
    this.installStyles();
  }

  async show(request: HostMarkdownOutputRequest): Promise<void> {
    this.title.textContent = request.title?.trim() || 'AI 输出';
    this.subtitle.textContent = request.subtitle?.trim() || '';
    this.content.replaceChildren();
    this.root.hidden = false;
    await this.markdownRenderer.renderMarkdownContent(this.content, request.markdown, false);
    this.markdownRenderer.beautifyContent(this.content);
  }

  hide(): void { this.root.hidden = true; }

  dispose(): void {
    this.hide();
    document.removeEventListener('keydown', this.onKeydown);
    this.root.remove();
  }

  private installStyles(): void {
    const style = document.createElement('style');
    style.textContent = `
      .host-markdown-output[hidden]{display:none}
      .host-markdown-output{position:fixed;z-index:2147483000;inset:0;display:flex;align-items:center;justify-content:center;padding:20px max(16px,env(safe-area-inset-right)) max(20px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left));font-family:system-ui,-apple-system,sans-serif}
      .host-markdown-output__backdrop{position:absolute;inset:0;width:100%;height:100%;border:0;background:rgba(17,27,42,.48)}
      .host-markdown-output__panel{position:relative;display:flex;flex-direction:column;width:min(760px,100%);max-height:min(85vh,820px);max-height:min(85dvh,820px);min-height:0;padding:18px;border:1px solid #e4eaf2;border-radius:18px;background:#fff;color:inherit;box-shadow:0 18px 60px #0f1c3038}
      .host-markdown-output__header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 14px}
      .host-markdown-output__heading{min-width:0}
      .host-markdown-output__heading strong{font-size:18px;color:#26364b}
      .host-markdown-output__subtitle{margin:4px 0 0;color:#8995a4;font-size:11px}
      .host-markdown-output__close{flex:none;min-height:36px;padding:6px 12px;border:0;border-radius:9px;background:#f1f3f7;color:#526078;font-size:13px}
      .host-markdown-output__content{min-height:0;overflow:auto;overscroll-behavior:contain;overflow-wrap:anywhere;word-break:break-word}
      .host-markdown-output__content>.markdown-content{max-width:100%}
    `;
    this.root.append(style);
  }
}
