/**
 * 消息正文渲染与内容增强：Markdown、URL/SGF 卡片、任务与定时任务链接。
 */
import { typewriterEffectHTML } from '../../../../../clients/web/assistant/typewriter';
import {
  isLibUrl, describeLibUrl, isKatagoUrl, describeKatagoUrl,
} from '../../../../../domain/intent/libUrl';

/**
 * 按 URL 把消息文本切成 [{text},{url},...] 片段，供用户消息气泡生成「复制」卡片。
 *
 * 为什么不用旧的 /(?:https?|lib|katago):\/\/[^\s]+/ 单一正则：
 * 旧规则以「空白」为唯一边界。中文用户常把问句直接贴在链接后面、中间没有空格
 * （如 https://example.com/这个网页讲了什么），整段汉字会被当成 URL 的一部分，
 * 复制按钮于是把问句一起复制走。
 *
 * 依据（非经验值）：RFC 3986 §2 规定 URI 字符必须是 ASCII 的 unreserved /
 * reserved 子集，非 ASCII 字符只有 percent-encode 后才能出现在合法 http(s)
 * URL 里。因此把 http(s) 的边界定为「第一个不属于该 ASCII 集合的字符」：
 * 汉字、中文标点自动成为边界，且不会误切含 %E4%B8%AD 这类编码的路径/查询。
 *
 * lib:// / katago:// 是本项目自定义的纯 ASCII 伪协议（category/id 均为字母、
 * 数字、连字符、hex），不存在中文粘连场景，沿用「到空白为止」保持原行为，
 * 复制的仍是完整伪协议串。
 *
 * 不做「尾部英文标点剥离」：? ! , ) 等本身是合法的 URI sub-delims / query
 * 字符，靠规则无法区分「URL 内」与「句末标点」，强行剥会误伤合法链接；
 * 中文场景的标点已由非 ASCII 边界正确处理。
 */
/** RFC 3986 unreserved + reserved + '%'；http(s) URL 的合法 ASCII 主体 */
const HTTP_URL_BODY = /[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/;
/** 自定义伪协议主体：沿用旧的「到空白为止」 */
const PSEUDO_URL_BODY = /[^\s]+/;
const URL_HEAD = /(?:https?|lib|katago):\/\//gi;

interface UrlTextPart { type: 'text' | 'url'; value: string }

function splitMessageByUrls(text: string): UrlTextPart[] {
  const parts: UrlTextPart[] = [];
  let cursor = 0;
  const head = new RegExp(URL_HEAD.source, 'gi');
  let match: RegExpExecArray | null;
  while ((match = head.exec(text)) !== null) {
    const start = match.index;
    const isHttp = match[0].toLowerCase().startsWith('http');
    const rest = text.slice(start + match[0].length);
    const body = (isHttp ? HTTP_URL_BODY : PSEUDO_URL_BODY).exec(rest);
    if (!body) continue; // 只有 "https://" 没有主体，不当 URL
    const url = match[0] + body[0];
    if (start > cursor) parts.push({ type: 'text', value: text.slice(cursor, start) });
    parts.push({ type: 'url', value: url });
    cursor = start + url.length;
    head.lastIndex = cursor;
  }
  if (cursor < text.length) parts.push({ type: 'text', value: text.slice(cursor) });
  return parts;
}

/**
 * 消息渲染器
 * 实现 IMessageRenderer 接口，渲染消息到 UI
 */

export class MessageContentRenderer {
  constructor(private readonly onTaskIdClick: (taskId: string) => void) {}

  /**
   * 美化 AI 消息中的 URL 和 SGF 内容
   * 在 markdown 渲染完成后，遍历 DOM 进行后处理
   */
  private beautifyContent(container: Element): void {
    // 1. 处理 <a> 标签：将独立 URL 链接转为卡片
    this.beautifyLinks(container);
    // 2. 处理 <code> / <pre> 中的 SGF 数据
    this.beautifySgfBlocks(container);
    // 3. 纯文本中的裸 URL 已由 beautifyLinks 覆盖，行内链接保留 <a> 标签即可
  }

  /**
   * 将 markdown 渲染后的独立 <a> 标签转为 URL 卡片
   * 仅处理独占一行的链接（前后无其他文本）
   */
  private beautifyLinks(container: Element): void {
    // 宿主展示块（.display-block）里的链接由宿主按配方声明生成，文本 ≠ href，
    // 列表项 / 单元格只有一个 <a> 时会被下面的 isStandaloneLink 误判成「独占一行链接」
    // 并替换成 URL 卡片。展示块由宿主按固定骨架生成，不做链接卡片后处理。
    const links = container.querySelectorAll<HTMLAnchorElement>(
      '.markdown-content:not(.display-block) a',
    );
    
    links.forEach(link => {
      const href = link.getAttribute('href') || '';
      // 支持在线链接（http/https）与内置棋谱库链接（lib:// / katago://）
      if (!href || !(href.startsWith('http') || href.startsWith('lib://') || href.startsWith('katago://'))) return;
      
      // 跳过已有特殊处理的链接（taskId、schedule 等）
      if (href.startsWith('javascript:') || href.startsWith('schedule-')) return;
      
      // 只处理独占一行的链接：链接文本等于 href，或父元素只有这一个子节点
      const parent = link.parentElement;
      if (!parent) return;
      
      const isStandaloneLink = (
        (link.textContent?.trim() === href) ||
        (parent.tagName === 'P' && parent.childNodes.length === 1) ||
        (parent.childNodes.length === 1 && parent.textContent?.trim() === link.textContent?.trim())
      );
      
      if (!isStandaloneLink) return;
      
      // 创建 URL 卡片
      const card = document.createElement('div');
      card.className = 'url-card';
      card.innerHTML = `
        <div class="url-card-header"><span class="url-label">🔗 链接</span><button class="copy-btn" data-copy="${this.escapeHtml(href)}">复制</button></div>
        <div class="url-card-body"><a href="${this.escapeHtml(href)}" target="_blank">${this.escapeHtml(href)}</a></div>
      `;
      
      // 替换父元素（<p> 包裹的链接）或链接本身
      if (parent.tagName === 'P' && parent.parentElement?.classList.contains('markdown-content')) {
        parent.replaceWith(card);
      } else {
        link.replaceWith(card);
      }
    });
    
    // 绑定复制按钮
    this.bindCopyButtons(container);
  }

  /**
   * 处理 <code>/<pre> 中的 SGF 数据，转为 SGF 卡片
   */
  private beautifySgfBlocks(container: Element): void {
    const codeBlocks = container.querySelectorAll<HTMLElement>('.markdown-content pre code, .markdown-content code');
    
    codeBlocks.forEach(codeEl => {
      const text = codeEl.textContent || '';
      if (!this.isSgfContent(text)) return;
      
      // 去掉换行符，紧凑显示
      const compactText = text.replace(/\r?\n/g, '');
      const card = document.createElement('div');
      card.className = 'sgf-card';
      card.innerHTML = `
        <div class="sgf-card-header">
          <span class="sgf-label">♟ SGF 棋谱数据</span>
          <button class="copy-btn" data-copy="${this.escapeHtml(text)}">复制</button>
        </div>
        <div class="sgf-card-body">${this.escapeHtml(compactText)}</div>
      `;
      
      // 如果是 <pre><code> 结构，替换 <pre>
      const pre = codeEl.closest('pre');
      if (pre) {
        pre.replaceWith(card);
      } else {
        codeEl.replaceWith(card);
      }
    });
    
    this.bindCopyButtons(container);
  }

  /**
   * 处理纯文本中的裸 URL（未被 markdown 解析为链接的）
   */
  /**
   * 渲染用户消息，美化 URL 和 SGF
   */
  private renderUserMessage(contentDiv: HTMLElement, text: string): void {
    const MAX_DISPLAY_LENGTH = 200;
    
    // 1. 尝试从文本中提取 SGF 片段
    const sgfMatch = text.match(/\(\s*;/);
    
    if (sgfMatch && sgfMatch.index !== undefined) {
      const sgfStart = sgfMatch.index;
      const beforeText = text.substring(0, sgfStart).trim();
      
      // 用括号匹配找到 SGF 结束位置
      let sgfEnd = text.length;
      let depth = 0;
      for (let i = sgfStart; i < text.length; i++) {
        if (text[i] === '(') depth++;
        if (text[i] === ')') {
          depth--;
          if (depth === 0) { sgfEnd = i + 1; break; }
        }
      }
      
      const sgfText = text.substring(sgfStart, sgfEnd);
      const afterText = text.substring(sgfEnd).trim();
      
      // SGF 前面的文本
      if (beforeText) {
        const displayBefore = beforeText.length > MAX_DISPLAY_LENGTH
          ? beforeText.substring(0, MAX_DISPLAY_LENGTH) + '...' : beforeText;
        contentDiv.appendChild(document.createTextNode(displayBefore));
      }
      
      // SGF 卡片
      const compactSgf = sgfText.replace(/\r?\n/g, '');
      const displaySgf = compactSgf.length > MAX_DISPLAY_LENGTH
        ? compactSgf.substring(0, MAX_DISPLAY_LENGTH) + '...' : compactSgf;
      const card = document.createElement('div');
      card.className = 'sgf-card';
      card.innerHTML = `
        <div class="sgf-card-header">
          <span class="sgf-label">♟ SGF 棋谱数据</span>
          <button class="copy-btn" data-copy="${this.escapeHtml(sgfText)}">复制</button>
        </div>
        <div class="sgf-card-body">${this.escapeHtml(displaySgf)}</div>
      `;
      contentDiv.appendChild(card);
      
      // SGF 后面的文本
      if (afterText) {
        const displayAfter = afterText.length > MAX_DISPLAY_LENGTH
          ? afterText.substring(0, MAX_DISPLAY_LENGTH) + '...' : afterText;
        contentDiv.appendChild(document.createTextNode(displayAfter));
      }
      
      this.bindCopyButtons(contentDiv);
      return;
    }
    
    // 2. 检测是否包含 URL（在线 http/https + 内置棋谱库 lib:// / katago://）
    //
    // 切分规则（splitMessageByUrls）见文件底部工具函数：http(s) 按 RFC 3986
    // 允许的 ASCII 字符切，中文问句/中文标点因非 URI 合法字符自动成为边界 ——
    // 修复「先贴链接再紧跟中文提问」时整段文字被吞进 URL 的问题。
    const parts = splitMessageByUrls(text);
    const hasUrl = parts.some((part) => part.type === 'url');
    
    if (hasUrl) {
      
      for (const part of parts) {
        if (part.type === 'url') {
          const card = document.createElement('div');
          card.className = 'url-card';
          // lib:// / katago:// 是内置棋谱库协议，不是可跳转的外链：只展示描述 + 复制
          if (isLibUrl(part.value)) {
            card.innerHTML = `
              <div class="url-card-header"><span class="url-label">📚 内置棋谱</span><button class="copy-btn" data-copy="${this.escapeHtml(part.value)}">复制</button></div>
              <div class="url-card-body"><span>${this.escapeHtml(describeLibUrl(part.value))}</span></div>
            `;
          } else if (isKatagoUrl(part.value)) {
            card.innerHTML = `
              <div class="url-card-header"><span class="url-label">🧠 KataGo 棋谱</span><button class="copy-btn" data-copy="${this.escapeHtml(part.value)}">复制</button></div>
              <div class="url-card-body"><span>${this.escapeHtml(describeKatagoUrl(part.value))}</span></div>
            `;
          } else {
            card.innerHTML = `
              <div class="url-card-header"><span class="url-label">🔗 链接</span><button class="copy-btn" data-copy="${this.escapeHtml(part.value)}">复制</button></div>
              <div class="url-card-body"><a href="${this.escapeHtml(part.value)}" target="_blank">${this.escapeHtml(part.value)}</a></div>
            `;
          }
          contentDiv.appendChild(card);
        } else {
          const textContent = part.value.length > MAX_DISPLAY_LENGTH
            ? part.value.substring(0, MAX_DISPLAY_LENGTH) + '...'
            : part.value;
          contentDiv.appendChild(document.createTextNode(textContent));
        }
      }
      this.bindCopyButtons(contentDiv);
      return;
    }
    
    // 3. 普通文本
    const displayText = text.length > MAX_DISPLAY_LENGTH
      ? text.substring(0, MAX_DISPLAY_LENGTH) + '...'
      : text;
    contentDiv.appendChild(document.createTextNode(displayText));
  }

  /**
   * 检测文本是否为 SGF 内容
   */
  private isSgfContent(text: string): boolean {
    const trimmed = text.trim();
    // SGF 以 ( 开头，包含 ;GM[ 或 ;B[ 或 ;W[ 等围棋属性标记
    if (!trimmed.startsWith('(') || trimmed.length <= 10) return false;
    return /;(?:GM|FF|CA|SZ|PB|PW|B|W|RE|KM)\[/.test(trimmed);
  }

  /**
   * 绑定复制按钮点击事件
   */
  bindCopyButtons(container: Element): void {
    const buttons = container.querySelectorAll<HTMLButtonElement>('.copy-btn:not([data-bound])');
    buttons.forEach(btn => {
      btn.setAttribute('data-bound', 'true');
      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        const textToCopy = btn.getAttribute('data-copy') || '';
        try {
          await navigator.clipboard.writeText(textToCopy);
          btn.textContent = '已复制';
          btn.classList.add('copied');
          setTimeout(() => {
            btn.textContent = '复制';
            btn.classList.remove('copied');
          }, 2000);
        } catch {
          // fallback: textarea + execCommand
          const textarea = document.createElement('textarea');
          textarea.value = textToCopy;
          textarea.style.position = 'fixed';
          textarea.style.opacity = '0';
          document.body.appendChild(textarea);
          textarea.select();
          document.execCommand('copy');
          document.body.removeChild(textarea);
          btn.textContent = '已复制';
          btn.classList.add('copied');
          setTimeout(() => {
            btn.textContent = '复制';
            btn.classList.remove('copied');
          }, 2000);
        }
      });
    });
  }

  /**
   * HTML 转义
   */
  private escapeHtml(text: string): string {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

    // 处理 taskId 链接（渲染后处理）
  private processTaskIdLinks(container: HTMLElement): void {
    
    // 遍历所有文本节点，将 taskId 转换为可点击链接
    const walker = document.createTreeWalker(
      container,
      NodeFilter.SHOW_TEXT,
      null
    );
    
    const textNodes: Text[] = [];
    while (walker.nextNode()) {
      textNodes.push(walker.currentNode as Text);
    }
    
    // 处理每个文本节点
    textNodes.forEach(textNode => {
      const text = textNode.textContent || '';
      // UUID 格式包含 0-9 和 a-f
      const taskIdPattern = /task_\d+_[0-9a-f]+/g;
      
      if (taskIdPattern.test(text)) {
        const fragment = document.createDocumentFragment();
        let lastIndex = 0;
        // 重置正则表达式的 lastIndex
        taskIdPattern.lastIndex = 0;
        const matches = text.matchAll(taskIdPattern);
        
        for (const match of matches) {
          // 添加前面的文本
          if (match.index !== undefined && match.index > lastIndex) {
            fragment.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
          }
          
          // 添加 taskId 链接
          const link = document.createElement('a');
          link.href = 'javascript:void(0)';
          link.className = 'task-id-link';
          link.setAttribute('data-task-id', match[0]);
          link.textContent = match[0];
          link.style.cssText = 'color: #667eea; cursor: pointer; text-decoration: underline;';
          
          link.addEventListener('click', (e) => {
            e.preventDefault();
            const taskId = (e.target as HTMLElement).getAttribute('data-task-id');
            if (taskId) {
              this.onTaskIdClick(taskId);
            }
          });
          
          fragment.appendChild(link);
          lastIndex = match.index !== undefined ? match.index + match[0].length : lastIndex;
        }
        
        // 添加剩余文本
        if (lastIndex < text.length) {
          fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
        }
        
        // 替换原节点
        textNode.parentNode?.replaceChild(fragment, textNode);
      }
    });
  }

  /**
   * 处理 schedule delete 链接
   * 检测 href 以 "schedule-delete:" 开头的链接，点击后直接发送删除指令
   */
  private processScheduleDeleteLinks(container: HTMLElement): void {
    // 处理 schedule-run: 链接
    const runLinks = container.querySelectorAll<HTMLAnchorElement>('a[href^="schedule-run:"]');
    runLinks.forEach(link => {
      const href = link.getAttribute('href');
      if (!href) return;
      
      const scheduleId = href.replace('schedule-run:', '');
      
      link.setAttribute('href', 'javascript:void(0)');
      link.style.color = '#4caf50';
      link.addEventListener('click', (e) => {
        e.preventDefault();
        if (typeof (window as any).quickSend === 'function') {
          (window as any).quickSend(`/schedule run ${scheduleId}`);
        }
      });
    });
    
    // 处理 schedule-delete: 链接
    const links = container.querySelectorAll<HTMLAnchorElement>('a[href^="schedule-delete:"]');
    
    links.forEach(link => {
      const href = link.getAttribute('href');
      if (!href) return;
      
      const scheduleId = href.replace('schedule-delete:', '');
      
      link.setAttribute('href', 'javascript:void(0)');
      link.style.color = '#f44336';
      link.addEventListener('click', (e) => {
        e.preventDefault();
        if (typeof (window as any).quickSend === 'function') {
          (window as any).quickSend(`/schedule delete ${scheduleId}`);
        }
      });
    });
    
    // 处理 schedule-result: 链接
    const resultLinks = container.querySelectorAll<HTMLAnchorElement>('a[href^="schedule-result:"]');
    resultLinks.forEach(link => {
      const href = link.getAttribute('href');
      if (!href) return;
      
      const scheduleId = href.replace('schedule-result:', '');
      
      link.setAttribute('href', 'javascript:void(0)');
      link.style.color = '#667eea';
      link.addEventListener('click', (e) => {
        e.preventDefault();
        if (typeof (window as any).quickSend === 'function') {
          (window as any).quickSend(`/schedule result ${scheduleId}`);
        }
      });
    });
    
    // 处理 store-clear: 链接
    const storeClearLinks = container.querySelectorAll<HTMLAnchorElement>('a[href^="store-clear:"]');
    storeClearLinks.forEach(link => {
      link.setAttribute('href', 'javascript:void(0)');
      link.style.color = '#f44336';
      link.addEventListener('click', (e) => {
        e.preventDefault();
        if (typeof (window as any).quickSend === 'function') {
          (window as any).quickSend('/store clear');
        }
      });
    });
  }

  /** 渲染普通 Markdown 正文；打字机时序与原实现保持一致。 */
  async renderMarkdownContent(
    contentDiv: HTMLElement,
    text: string,
    useTypewriter: boolean,
  ): Promise<void> {
    try {
      const { marked } = await import('marked');
      marked.setOptions({ breaks: true, gfm: true });
      const htmlContent = await marked.parse(text);
      const textDiv = document.createElement('div');
      textDiv.className = 'markdown-content';
      contentDiv.appendChild(textDiv);
      if (useTypewriter) {
        await typewriterEffectHTML(textDiv, htmlContent, { speed: 30 });
      } else {
        textDiv.innerHTML = htmlContent;
      }
    } catch {
      contentDiv.appendChild(document.createTextNode(text));
    }
  }
}
