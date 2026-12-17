import { MessageContentRenderer } from '../pages/assistant/MessageContentRenderer';

export interface HostMarkdownOutputRequest {
  title?: string;
  subtitle?: string;
  markdown: string;
  refreshable?: boolean;
}

export type HostMarkdownOutputAction = 'refresh' | 'close';

/** 小程序输出弹层：Markdown 正文复用 Chat 的渲染器与样式。 */
export class HostMarkdownOutputDialog {
  private readonly root: HTMLDivElement;
  private readonly title: HTMLElement;
  private readonly subtitle: HTMLElement;
  private readonly content: HTMLElement;
  private readonly refresh: HTMLButtonElement;
  private resolveAction: ((action: HostMarkdownOutputAction) => void) | null = null;
  private readonly refresh: HTMLButtonElement;
  private resolveAction: ((action: HostMarkdownOutputAction) => void) | null = null;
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
    backdrop.addEventListener('click', () => this.hide('close'));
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
    close.addEventListener('click', () => this.hide('close'));
    this.refresh = document.createElement('button');
    this.refresh.className = 'host-markdown-output__refresh';
    this.refresh.type = 'button';
    this.refresh.textContent = '↻';
    this.refresh.title = '刷新并重新分析';
    this.refresh.setAttribute('aria-label', '刷新并重新分析');
    this.refresh.hidden = true;
    this.refresh.addEventListener('click', () => this.hide('refresh'));
    const actions = document.createElement('div');
    actions.className = 'host-markdown-output__actions';
    actions.append(this.refresh, close);
    header.append(heading, actions);
    this.content = document.createElement('article');
    this.content.className = 'host-markdown-output__content';
    this.content.setAttribute('aria-live', 'polite');
    panel.append(header, this.content);
    this.root.append(backdrop, panel);
    host.append(this.root);
    document.addEventListener('keydown', this.onKeydown);
    this.installStyles();
  }

  async show(request: HostMarkdownOutputRequest): Promise<HostMarkdownOutputAction | void> {
    this.hide('close');
    const actionPromise = request.refreshable
      ? new Promise<HostMarkdownOutputAction>((resolve) => { this.resolveAction = resolve; })
      : null;
    this.refresh.hidden = request.refreshable !== true;
    this.title.textContent = request.title?.trim() || 'AI 输出';
    this.subtitle.textContent = request.subtitle?.trim() || '';
    this.content.replaceChildren();
    this.root.hidden = false;
    // 兼容模型偶尔输出的全角星号强调标记（＊文字＊），统一转成标准 Markdown。
    const markdown = request.markdown.replace(/＊([^＊]+)＊/g, '**$1**');
    await this.markdownRenderer.renderMarkdownContent(this.content, markdown, false);
    this.markdownRenderer.beautifyContent(this.content);
    if (actionPromise) return actionPromise;
  }

  hide(action: HostMarkdownOutputAction = 'close'): void {
    this.root.hidden = true;
    const resolve = this.resolveAction;
    this.resolveAction = null;
    resolve?.(action);
  }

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
      .host-markdown-output__panel{position:relative;display:flex;flex-direction:column;width:min(520px,100%);max-height:min(85vh,820px);max-height:min(85dvh,820px);min-height:0;padding:18px;border:1px solid #e4eaf2;border-radius:18px;background:#fff;color:inherit;box-shadow:0 18px 60px #0f1c3038}
      .host-markdown-output__header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 14px}
      .host-markdown-output__heading{min-width:0}
      .host-markdown-output__heading strong{font-size:18px;color:#26364b}
      .host-markdown-output__subtitle{margin:4px 0 0;color:#8995a4;font-size:11px}
      .host-markdown-output__actions{display:flex;align-items:center;gap:8px;flex:none}
      .host-markdown-output__refresh{width:36px;min-height:36px;padding:0;border:0;border-radius:9px;background:#edf2fc;color:#365fae;font-size:23px;line-height:1}
      .host-markdown-output__refresh[hidden]{display:none}
      .host-markdown-output__actions{display:flex;align-items:center;gap:8px;flex:none}
      .host-markdown-output__refresh{width:36px;min-height:36px;padding:0;border:0;border-radius:9px;background:#edf2fc;color:#365fae;font-size:23px;line-height:1}
      .host-markdown-output__refresh[hidden]{display:none}
      .host-markdown-output__close{flex:none;min-height:36px;padding:6px 12px;border:0;border-radius:9px;background:#f1f3f7;color:#526078;font-size:13px}
      .host-markdown-output__content{min-height:0;overflow:auto;overscroll-behavior:contain;overflow-wrap:anywhere;word-break:break-word}
      .host-markdown-output__content>.markdown-content{max-width:100%;min-width:0;font-size:14px;line-height:1.65;color:#344054}
      .host-markdown-output__content .markdown-content p{margin:.45em 0}
      .host-markdown-output__content .markdown-content h1,.host-markdown-output__content .markdown-content h2,.host-markdown-output__content .markdown-content h3{margin:.9em 0 .4em;line-height:1.4;color:#26364b}
      .host-markdown-output__content .markdown-content ul,.host-markdown-output__content .markdown-content ol{margin:.35em 0;padding-left:1.15em}
      .host-markdown-output__content .markdown-content li{padding-left:0;margin:.18em 0;line-height:1.6}
      .host-markdown-output__content .markdown-content li>ul,.host-markdown-output__content .markdown-content li>ol{margin:.12em 0;padding-left:.9em}
      .host-markdown-output__content .markdown-content strong{font-weight:700;color:#26364b}
      .host-markdown-output__content .markdown-content em{font-style:italic}
      .host-markdown-output__content .markdown-content table{display:block;width:100%;max-width:100%;overflow-x:auto;border-collapse:collapse;border-spacing:0;margin:.7em 0;font-size:13px;-webkit-overflow-scrolling:touch}
      .host-markdown-output__content .markdown-content thead{background:#f3f5f8}
      .host-markdown-output__content .markdown-content th,.host-markdown-output__content .markdown-content td{padding:7px 9px;border:1px solid #d7dee8;text-align:left;vertical-align:top;white-space:normal}
      .host-markdown-output__content .markdown-content th{font-weight:700;color:#344054;background:#f3f5f8}
      .host-markdown-output__content .markdown-content blockquote{margin:.6em 0;padding:.15em .75em;border-left:3px solid #c5d2e5;color:#667085;background:#f7f9fc}
      .host-markdown-output__content .markdown-content pre{max-width:100%;overflow:auto;padding:10px;border-radius:8px;background:#f3f5f8}
      .host-markdown-output__content .markdown-content code{overflow-wrap:anywhere}
      .host-markdown-output__content .markdown-content a{color:#356bb4;overflow-wrap:anywhere}
      @media(max-width:480px){.host-markdown-output__panel{padding:14px}.host-markdown-output__content .markdown-content{font-size:14px}.host-markdown-output__content .markdown-content ul,.host-markdown-output__content .markdown-content ol{padding-left:1em}.host-markdown-output__content .markdown-content li>ul,.host-markdown-output__content .markdown-content li>ol{padding-left:.75em}}
    `;
    this.root.append(style);
  }
}
