export interface HostMarkdownOutputRequest {
  title?: string;
  subtitle?: string;
  markdown: string;
}

/** 宿主统一的 Markdown 输出弹层，小程序通过 miniapp.output.show() 调用。 */
export class HostMarkdownOutputDialog {
  private readonly root: HTMLDivElement;
  private readonly title: HTMLElement;
  private readonly subtitle: HTMLElement;
  private readonly content: HTMLElement;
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

  show(request: HostMarkdownOutputRequest): void {
    this.title.textContent = request.title?.trim() || 'AI 输出';
    this.subtitle.textContent = request.subtitle?.trim() || '';
    this.render(request.markdown);
    this.root.hidden = false;
  }

  hide(): void { this.root.hidden = true; }

  dispose(): void {
    this.hide();
    document.removeEventListener('keydown', this.onKeydown);
    this.root.remove();
  }

  private render(markdown: string): void {
    this.content.replaceChildren();
    const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
    let index = 0;
    while (index < lines.length) {
      const line = lines[index];
      if (!line.trim()) { index++; continue; }
      if (/^\s*\x60{3}/.test(line)) {
        const code: string[] = [];
        index++;
        while (index < lines.length && !/^\s*\x60{3}/.test(lines[index])) code.push(lines[index++]);
        if (index < lines.length) index++;
        const pre = document.createElement('pre');
        const codeNode = document.createElement('code');
        codeNode.textContent = code.join('\n');
        pre.append(codeNode);
        this.content.append(pre);
        continue;
      }
      const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+)$/);
      if (heading) {
        const node = document.createElement('h' + Math.min(4, heading[1].length));
        this.appendInline(node, heading[2].replace(/\s+#+\s*$/, ''));
        this.content.append(node);
        index++;
        continue;
      }
      if (/^\s*>/.test(line)) {
        const quote = document.createElement('blockquote');
        while (index < lines.length && /^\s*>/.test(lines[index])) {
          const p = document.createElement('p');
          this.appendInline(p, lines[index++].replace(/^\s*>\s?/, ''));
          quote.append(p);
        }
        this.content.append(quote);
        continue;
      }
      if (/^\s*[-+*]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
        const ordered = /^\s*\d+[.)]\s+/.test(line);
        const list = document.createElement(ordered ? 'ol' : 'ul');
        const pattern = ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-+*]\s+/;
        while (index < lines.length && pattern.test(lines[index])) {
          const item = document.createElement('li');
          this.appendInline(item, lines[index++].replace(pattern, ''));
          list.append(item);
        }
        this.content.append(list);
        continue;
      }
      if (line.includes('|') && index + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[index + 1])) {
        const cells = (value: string) => value.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
        const table = document.createElement('table');
        const thead = document.createElement('thead');
        const header = document.createElement('tr');
        cells(line).forEach(value => {
          const th = document.createElement('th');
          this.appendInline(th, value);
          header.append(th);
        });
        thead.append(header);
        table.append(thead);
        const tbody = document.createElement('tbody');
        index += 2;
        while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
          const row = document.createElement('tr');
          cells(lines[index++]).forEach(value => {
            const td = document.createElement('td');
            this.appendInline(td, value);
            row.append(td);
          });
          tbody.append(row);
        }
        table.append(tbody);
        this.content.append(table);
        continue;
      }
      const paragraph = document.createElement('p');
      this.appendInline(paragraph, line);
      index++;
      while (index < lines.length && lines[index].trim()
        && !/^\s*(\x60{3}|#{1,6}\s|>|[-+*]\s+|\d+[.)]\s+)/.test(lines[index])) {
        paragraph.append(document.createTextNode('\n'));
        this.appendInline(paragraph, lines[index++]);
      }
      this.content.append(paragraph);
    }
  }

  private appendInline(parent: HTMLElement, value: string): void {
    const pattern = /(\x60[^\x60]+\x60|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|\*[^*]+\*|_[^_]+_|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/g;
    let offset = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(value))) {
      if (match.index > offset) parent.append(document.createTextNode(value.slice(offset, match.index)));
      const token = match[0];
      let node: HTMLElement;
      if (token.charCodeAt(0) === 96) {
        node = document.createElement('code');
        node.textContent = token.slice(1, -1);
      } else if (token.startsWith('**') || token.startsWith('__')) {
        node = document.createElement('strong');
        node.textContent = token.slice(2, -2);
      } else if (token.startsWith('~~')) {
        node = document.createElement('del');
        node.textContent = token.slice(2, -2);
      } else if (token.startsWith('*') || token.startsWith('_')) {
        node = document.createElement('em');
        node.textContent = token.slice(1, -1);
      } else {
        const link = document.createElement('a');
        link.textContent = match[2];
        link.href = match[3];
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        node = link;
      }
      parent.append(node);
      offset = match.index + token.length;
    }
    if (offset < value.length) parent.append(document.createTextNode(value.slice(offset)));
  }

  private installStyles(): void {
    const style = document.createElement('style');
    style.textContent = `
      .host-markdown-output[hidden]{display:none}
      .host-markdown-output{position:fixed;z-index:2147483000;inset:0;display:flex;align-items:center;justify-content:center;padding:20px max(16px,env(safe-area-inset-right)) max(20px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left));font-family:system-ui,-apple-system,sans-serif}
      .host-markdown-output__backdrop{position:absolute;inset:0;width:100%;height:100%;border:0;background:rgba(17,27,42,.48)}
      .host-markdown-output__panel{position:relative;display:flex;flex-direction:column;width:min(680px,100%);max-height:min(85vh,820px);max-height:min(85dvh,820px);min-height:0;padding:18px;border:1px solid #e4eaf2;border-radius:18px;background:#fff;color:#40536d;box-shadow:0 18px 60px #0f1c3038}
      .host-markdown-output__header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 14px}
      .host-markdown-output__heading{min-width:0}
      .host-markdown-output__heading strong{font-size:18px;color:#26364b}
      .host-markdown-output__subtitle{margin:4px 0 0;color:#8995a4;font-size:11px}
      .host-markdown-output__close{flex:none;min-height:36px;padding:6px 12px;border:0;border-radius:9px;background:#f1f3f7;color:#526078;font-size:13px}
      .host-markdown-output__content{min-height:0;overflow:auto;overscroll-behavior:contain;font-size:14px;line-height:1.8;overflow-wrap:anywhere;word-break:break-word}
      .host-markdown-output__content h1,.host-markdown-output__content h2,.host-markdown-output__content h3,.host-markdown-output__content h4{margin:1.15em 0 .45em;color:#273b58;line-height:1.4}
      .host-markdown-output__content h1{font-size:1.35em}.host-markdown-output__content h2{font-size:1.2em}.host-markdown-output__content h3{font-size:1.08em}.host-markdown-output__content h4{font-size:1em}
      .host-markdown-output__content p{margin:.55em 0;white-space:pre-wrap}
      .host-markdown-output__content ul,.host-markdown-output__content ol{margin:.5em 0;padding-left:1.5em}
      .host-markdown-output__content li{padding-left:.15em;margin:.2em 0}
      .host-markdown-output__content blockquote{margin:.7em 0;padding:.1em .9em;border-left:3px solid #c9d6ec;color:#687b98;background:#f7f9fc}
      .host-markdown-output__content code{padding:.12em .35em;border-radius:5px;background:#f0f3f8;color:#37527b;font-family:ui-monospace,monospace;font-size:.9em}
      .host-markdown-output__content pre{max-width:100%;overflow:auto;margin:.8em 0;padding:12px;border-radius:9px;background:#f3f5f8}
      .host-markdown-output__content pre code{padding:0;background:transparent;color:#34445c;white-space:pre}
      .host-markdown-output__content a{color:#356bb4;text-decoration:underline;overflow-wrap:anywhere}
      .host-markdown-output__content table{width:100%;border-collapse:collapse;margin:.8em 0;font-size:.9em}
      .host-markdown-output__content th,.host-markdown-output__content td{padding:7px 9px;border:1px solid #e4e9f0;text-align:left;vertical-align:top}
      .host-markdown-output__content th{background:#f4f6fa;color:#344b6b}
    `;
    this.root.append(style);
  }
}
