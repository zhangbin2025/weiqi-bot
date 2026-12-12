/**
 * 宿主结构化 Markdown 展示块渲染器
 *
 * 该通道只接收宿主按固定骨架生成、并对外部字段逐项转义的 Markdown，
 * 不接收模型回复文本。若解析失败，降级为 textContent 纯文本。
 */
export class DisplayBlockRenderer {
  async render(contentDiv: HTMLElement, markdown: string): Promise<void> {
    try {
      const { marked } = await import('marked');
      marked.setOptions({ breaks: true, gfm: true });
      const htmlContent = await marked.parse(markdown);
      const block = document.createElement('div');
      block.className = 'markdown-content display-block';
      block.innerHTML = htmlContent;
      // 展示块里的 http(s) 链接走宿主校验过的绝对 URL；聊天页是单页应用，
      // 同窗口跳走会丢掉会话视图，因此统一新窗口 + noopener/noreferrer。
      block.querySelectorAll<HTMLAnchorElement>('a[href^="http://"], a[href^="https://"]')
        .forEach((anchor) => {
          anchor.target = '_blank';
          anchor.rel = 'noopener noreferrer';
        });
      contentDiv.appendChild(block);
    } catch {
      const block = document.createElement('div');
      block.className = 'display-block';
      block.textContent = markdown;
      contentDiv.appendChild(block);
    }
  }
}
