/**
 * 消息渲染器
 * @module presentation/adapters/web/pages/assistant/AssistantRenderer
 */
import type { IMessageRenderer } from '../../../../../application/assistant/IMessageRenderer';
import type { PluginTraceStep } from '../../../../../domain/plugin/types';
import type { ChatAttachment } from '../../../../../application/chat/ChatAttachment';
import { typewriterEffectHTML } from '../../../../../clients/web/assistant/typewriter';
import { INTENT_CONFIG } from '../../../../../domain/intent/intent-config';
import {
  isLibUrl, describeLibUrl, isKatagoUrl, describeKatagoUrl,
} from '../../../../../domain/intent/libUrl';

/**
 * 纯展示用的意图标识名：chat 是「LLM 直接回复」的特殊意图，不属于 INTENT_CONFIG
 * （不进跳转/白名单/prompt），只在消息块上显示一个徽章。
 */
const CHAT_INTENT_LABEL = '聊天';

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
export class AssistantRenderer implements IMessageRenderer {
  /** 最近一次由 renderMessage 创建的消息节点；不依赖 chatContainer 的 :last-child。 */
  private lastRenderedMessage: HTMLElement | null = null;
  private activeStreamingMessage: {
    messageDiv: HTMLElement;
    contentDiv: HTMLElement;
    textDiv: HTMLElement;
    text: string;
  } | null = null;

  private messageActions?: {
    onDelete: (
      role: 'user' | 'assistant',
      content: string,
      timestamp?: number,
      messageId?: string,
    ) => Promise<boolean>;
  };
  private attachmentDownloadHandler?: (blob: Blob, filename: string) => Promise<void> | void;

  setMessageActions(actions: {
    onDelete: (
      role: 'user' | 'assistant',
      content: string,
      timestamp?: number,
      messageId?: string,
    ) => Promise<boolean>;
  }): void {
    this.messageActions = actions;
  }


  /** 把删除所需的原始字段绑定到消息节点，避免从渲染后的 innerText 反推历史 content。 */
  private bindDeleteIdentity(
    messageDiv: HTMLElement,
    content: string,
    isUser: boolean,
    timestamp?: number,
    messageId?: string,
  ): void {
    // 老会话没有 messageId 时不要生成临时 id：否则 deleteMessage 会按这个不存在的 id 精确查找，
    // 反而跳过 content/timestamp 的兼容回退。
    if (messageId) messageDiv.dataset['messageId'] = messageId;
    else delete messageDiv.dataset['messageId'];
    messageDiv.dataset['messageRole'] = isUser ? 'user' : 'assistant';
    messageDiv.dataset['messageContent'] = content;
    if (timestamp !== undefined) messageDiv.dataset['messageTimestamp'] = String(timestamp);
    else delete messageDiv.dataset['messageTimestamp'];
  }

  setAttachmentDownloadHandler(handler: (blob: Blob, filename: string) => Promise<void> | void): void {
    this.attachmentDownloadHandler = handler;
  }

  private attachMessageActions(
    messageDiv: HTMLElement,
    content: string,
    isUser: boolean,
    timestamp?: number,
    showDeleteAction = true,
    messageId?: string,
  ): HTMLElement {
    const toolbar = document.createElement('div');
    toolbar.className = 'message-actions';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', '消息操作');

    const copyButton = document.createElement('button');
    copyButton.type = 'button';
    copyButton.className = 'message-action-btn';
    copyButton.title = '复制消息';
    copyButton.setAttribute('aria-label', '复制消息');
    const copyIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"></rect><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"></path></svg>';
    copyButton.innerHTML = copyIcon;
    let copiedResetTimer: number | undefined;
    copyButton.addEventListener('click', async (event) => {
      event.stopPropagation();
      try {
        const content = messageDiv.querySelector<HTMLElement>('.message-content')?.innerText ?? '';
        await navigator.clipboard.writeText(content);
        copyButton.title = '已复制';
        copyButton.setAttribute('aria-label', '已复制');
        copyButton.classList.add('is-copied');
        copyButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5 9.5 17 19 7"></path></svg>';
        if (copiedResetTimer !== undefined) window.clearTimeout(copiedResetTimer);
        copiedResetTimer = window.setTimeout(() => {
          copyButton.title = '复制消息';
          copyButton.setAttribute('aria-label', '复制消息');
          copyButton.classList.remove('is-copied');
          copyButton.innerHTML = copyIcon;
          copiedResetTimer = undefined;
        }, 1200);
      } catch (error) {
        console.warn('[AssistantRenderer] 复制消息失败:', error);
      }
    });

    toolbar.append(copyButton);
    if (showDeleteAction) {
      const deleteButton = document.createElement('button');
      deleteButton.type = 'button';
      deleteButton.className = 'message-action-btn message-action-delete';
      deleteButton.title = '删除消息';
      deleteButton.setAttribute('aria-label', '删除消息');
      deleteButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 14h10l1-14M9 7V4h6v3"></path></svg>';
      deleteButton.addEventListener('click', async (event) => {
        event.stopPropagation();
        deleteButton.disabled = true;
        try {
          const role = messageDiv.dataset['messageRole'] === 'user' ? 'user' : 'assistant';
          const originalContent = messageDiv.dataset['messageContent'] ?? content;
          const rawTimestamp = messageDiv.dataset['messageTimestamp'];
          const originalTimestamp = rawTimestamp === undefined ? timestamp : Number(rawTimestamp);
          const messageId = messageDiv.dataset['messageId'];
          const deleted = await this.messageActions?.onDelete(role, originalContent, originalTimestamp, messageId);
          if (deleted) messageDiv.remove();
        } catch (error) {
          console.error('[AssistantRenderer] 删除消息失败:', error);
        } finally {
          deleteButton.disabled = false;
          messageDiv.classList.remove('message-actions-visible');
        }
      });
      toolbar.append(deleteButton);
    }

    let pressTimer: number | undefined;
    let longPressTriggered = false;
    let startX = 0;
    let startY = 0;
    const cancelPress = () => {
      if (pressTimer !== undefined) window.clearTimeout(pressTimer);
      pressTimer = undefined;
    };
    messageDiv.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse') return;
      startX = event.clientX;
      startY = event.clientY;
      cancelPress();
      pressTimer = window.setTimeout(() => {
        messageDiv.classList.add('message-actions-visible');
        longPressTriggered = true;
        pressTimer = undefined;
      }, 500);
    }, { passive: true });
    messageDiv.addEventListener('pointermove', (event) => {
      if (Math.abs(event.clientX - startX) > 10 || Math.abs(event.clientY - startY) > 10) cancelPress();
    }, { passive: true });
    messageDiv.addEventListener('pointerup', cancelPress, { passive: true });
    messageDiv.addEventListener('pointercancel', cancelPress, { passive: true });
    messageDiv.addEventListener('contextmenu', (event) => {
      // 只拦截触屏设备的系统长按菜单；桌面右键菜单保持浏览器默认行为。
      if (typeof window.matchMedia === 'function'
        && window.matchMedia('(hover: none) and (pointer: coarse)').matches) {
        event.preventDefault();
        messageDiv.classList.add('message-actions-visible');
      }
    });
    messageDiv.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('.message-actions')) {
        longPressTriggered = false;
        return;
      }
      if (longPressTriggered) {
        longPressTriggered = false;
        event.preventDefault();
        return;
      }
      if (messageDiv.classList.contains('message-actions-visible')) messageDiv.classList.remove('message-actions-visible');
    });
    return toolbar;
  }
  /**
   * 基于当前 URL 解析相对路径为绝对路径
   */
  private resolvePath(relativePath: string): string {
    // 完整 URL（http:// 或 https://）原样返回
    if (relativePath.startsWith('http:') || relativePath.startsWith('https:')) {
      return relativePath;
    }
    // 站内绝对路径（含 query）原样返回 —— 聊天页在 /assistant/ 下，
    // 旧实现按相对段拼接会把 /puzzle/index.html 变成 /assistant/puzzle/index.html。
    // 宿主注入的 actionUrl 一律是 isValidNavigateToPath 校验过的站内绝对路径。
    if (relativePath.startsWith('/')) return relativePath;
    const currentBase = window.location.pathname.substring(0, window.location.pathname.lastIndexOf('/'));
    const parts = currentBase.split('/').filter(p => p !== '');
    const relParts = relativePath.split('/');
    for (const part of relParts) {
      if (part === '..') parts.pop();
      else if (part !== '.' && part !== '') parts.push(part);
    }
    return '/' + parts.join('/');
  }

  renderAttachments(attachments: ChatAttachment[]): void {
    this.appendAttachments(this.lastRenderedMessage, attachments);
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
      await this.renderMarkdownContent(markdownContent, markdown.replace(/</g, '&lt;'), false);
      this.beautifyContent(markdownContent);
    }).catch(() => {
      content.textContent = '文件预览失败，请下载后查看。';
    });
  }

  beginStreamingMessage(): boolean {
    const chatContainer = document.getElementById('chatContainer');
    if (!chatContainer) return false;
    this.resetStreamingMessage();

    const messageDiv = document.createElement('div');
    messageDiv.className = 'message assistant';
    this.lastRenderedMessage = messageDiv;
    const messageActions = this.attachMessageActions(messageDiv, '', false, undefined, true);
    messageActions.querySelector<HTMLButtonElement>('.message-action-delete')?.setAttribute('disabled', 'true');
    const contentDiv = document.createElement('div');
    contentDiv.className = 'message-content';
    const messageBody = document.createElement('div');
    messageBody.className = 'message-body';
    const textDiv = document.createElement('div');
    textDiv.className = 'markdown-content';
    textDiv.style.whiteSpace = 'pre-wrap';
    contentDiv.appendChild(textDiv);
    messageBody.appendChild(contentDiv);

    const timeDiv = document.createElement('div');
    timeDiv.className = 'message-time';
    const timeLabel = document.createElement('span');
    timeLabel.textContent = this.formatTime(Date.now());
    timeDiv.append(timeLabel, messageActions);
    messageBody.appendChild(timeDiv);
    messageDiv.appendChild(messageBody);
    chatContainer.appendChild(messageDiv);
    messageDiv.scrollIntoView({ behavior: 'smooth', block: 'end' });
    this.activeStreamingMessage = { messageDiv, contentDiv, textDiv, text: '' };
    return true;
  }

  appendStreamingMessage(delta: string): void {
    const active = this.activeStreamingMessage;
    if (!active || !delta) return;
    active.text += delta;
    active.textDiv.appendChild(document.createTextNode(delta));
    if (delta.includes('\n')) active.contentDiv.classList.add('multi-line');
    active.messageDiv.scrollIntoView({ behavior: 'auto', block: 'end' });
  }

  resetStreamingMessage(): void {
    const active = this.activeStreamingMessage;
    if (!active) return;
    active.messageDiv.remove();
    if (this.lastRenderedMessage === active.messageDiv) this.lastRenderedMessage = null;
    this.activeStreamingMessage = null;
  }

  async finishStreamingMessage(
    text: string,
    actionUrl?: string,
    actionText?: string,
    displayMarkdown?: string,
    attachments?: ChatAttachment[],
    timestamp?: number,
    messageId?: string,
  ): Promise<void> {
    const active = this.activeStreamingMessage;
    if (!active) return;
    this.activeStreamingMessage = null;
    this.bindDeleteIdentity(active.messageDiv, text, false, timestamp, messageId);
    const deleteButton = active.messageDiv.querySelector<HTMLButtonElement>('.message-action-delete');
    if (deleteButton) deleteButton.disabled = false;
    active.textDiv.style.whiteSpace = '';
    if (text.includes('\n')) active.contentDiv.classList.add('multi-line');
    try {
      const { marked } = await import('marked');
      marked.setOptions({ breaks: true, gfm: true });
      active.textDiv.innerHTML = await marked.parse(text);
    } catch {
      active.textDiv.textContent = text;
    }
    this.beautifyContent(active.contentDiv);
    this.processTaskIdLinks(active.contentDiv);
    this.processScheduleDeleteLinks(active.contentDiv);

    if (actionUrl && actionText) {
      const actionBtn = document.createElement('a');
      actionBtn.className = 'action-btn';
      actionBtn.href = this.resolvePath(actionUrl);
      actionBtn.textContent = actionText;
      active.contentDiv.appendChild(actionBtn);
    }
    if (displayMarkdown) await this.renderDisplayBlock(active.contentDiv, displayMarkdown);
    if (attachments?.length) this.appendAttachments(active.messageDiv, attachments);
  }

  /** 附件直接绑定到所属消息节点，避免依赖可变的「最近一条消息」引用。 */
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
      if (this.attachmentDownloadHandler) {
        download.addEventListener('click', (event) => {
          event.preventDefault();
          void this.attachmentDownloadHandler?.(attachment.blob, attachment.label);
        });
      }
      actions.append(download);
      card.append(actions);
      holder.append(card);
    }
    if (holder.childElementCount) (body ?? bubble).append(holder);
  }

  async renderMessage(
    text: string,
    isUser: boolean,
    intent?: string | null,
    entities?: Record<string, any> | null,
    actionUrl?: string,
    actionText?: string,
    useTypewriter: boolean = true,
    taskId?: string,
    timestamp?: number,
    variant?: 'chat',
    displayMarkdown?: string,
    attachments?: ChatAttachment[],
    showDeleteAction = true,
    messageId?: string,
  ): Promise<void> {
    const chatContainer = document.getElementById('chatContainer');
    if (!chatContainer) return;
    const messageDiv = document.createElement('div');
    // 闲聊变体加专属 class：只影响 chat，功能消息 / 意图消息保持原样
    // variant 仅为兼容旧历史数据保留：chat 不再有专属样式，统一按普通消息块渲染
    messageDiv.className = `message ${isUser ? 'user' : 'assistant'}`;
    this.lastRenderedMessage = messageDiv;
    const messageActions = this.attachMessageActions(messageDiv, text, isUser, timestamp, showDeleteAction, messageId);
    this.bindDeleteIdentity(messageDiv, text, isUser, timestamp, messageId);
    
    // 如果提供了 taskId，设置 data-task-id 属性
    if (taskId) {
      messageDiv.setAttribute('data-task-id', taskId);
    }
    const contentDiv = document.createElement('div');
    contentDiv.className = 'message-content';
    if (text.includes('\n')) {
      contentDiv.classList.add('multi-line');
    }
    // 功能意图徽章照旧；chat 不在 INTENT_CONFIG 里，统一用「聊天」标签（兼容旧历史数据）
    if (intent && !isUser) {
      const badge = document.createElement('span');
      badge.className = 'intent-badge';
      badge.textContent = intent === 'chat'
        ? CHAT_INTENT_LABEL
        : (INTENT_CONFIG[intent]?.name || intent);
      contentDiv.appendChild(badge);
    }
    // variant='chat' 只用于显示：给普通消息块加「聊天」意图标识，不改消息块样式
    // （不重复画：上面 intent==='chat' 已经画过）
    if (!isUser && variant === 'chat' && intent !== 'chat') {
      const badge = document.createElement('span');
      badge.className = 'intent-badge';
      badge.textContent = CHAT_INTENT_LABEL;
      contentDiv.appendChild(badge);
    }
    if (entities && Object.keys(entities).length > 0) {
      const entityDiv = document.createElement('div');
      entityDiv.className = 'entity-list';
      entityDiv.innerHTML = '<strong>识别参数：</strong>';
      for (const [key, value] of Object.entries(entities)) {
        // 跳过 text 参数（用于周期性任务，不需要显示）
        if (key === 'text') continue;
        
        const item = document.createElement('div');
        item.className = 'entity-item';
        // 检查是否是URL，如果是则缩短显示
        const displayValue = this.formatEntityValue(key, value);
        item.innerHTML = `<strong>${key}:</strong> ${displayValue}`;
        entityDiv.appendChild(item);
      }
      // 如果只有 text 参数，不显示识别参数
      if (entityDiv.children.length > 1) {
        contentDiv.appendChild(entityDiv);
      }
    }
    const messageBody = document.createElement('div');
    messageBody.className = 'message-body';
    messageBody.appendChild(contentDiv);
    messageDiv.appendChild(messageBody);
    chatContainer.appendChild(messageDiv);
    
    // 滚动到新消息（使用 scrollIntoView 确保 scroll-margin-bottom 生效）
    messageDiv.scrollIntoView({ behavior: 'smooth', block: 'end' });
    if (!isUser) {
      await this.renderMarkdownContent(contentDiv, text, useTypewriter);
      // 渲染完成后美化内容（URL 卡片、SGF 卡片）；展示块稍后单独 append，
      // 让 beautifyLinks / beautifySgfBlocks / taskId / schedule 这些后处理
      // 完全看不到它（表格由宿主固定骨架生成，不需要也不该被改写）。
      this.beautifyContent(contentDiv);
      // 渲染完成后处理 taskId 链接
      this.processTaskIdLinks(contentDiv);
      // 处理 schedule delete 链接
      this.processScheduleDeleteLinks(contentDiv);
    } else {
      // 用户消息：美化 URL 和 SGF，普通文本截断
      this.renderUserMessage(contentDiv, text);
      // 用户消息也可能包含 taskId
      this.processTaskIdLinks(contentDiv);
    }
    // 显示消息时间
    const displayTimestamp = timestamp ?? Date.now();
    const timeDiv = document.createElement('div');
    timeDiv.className = 'message-time';
    const timeLabel = document.createElement('span');
    timeLabel.textContent = this.formatTime(displayTimestamp);
    timeDiv.append(timeLabel, messageActions);
    messageBody.appendChild(timeDiv);

    if (actionUrl && actionText) {
      const actionBtn = document.createElement('a');
      actionBtn.className = 'action-btn';
      actionBtn.href = this.resolvePath(actionUrl);
      actionBtn.textContent = actionText;
      contentDiv.appendChild(actionBtn);
    }

    // 宿主结构化展示块最后 append：不打字机、不进模型上下文，
    // 也不被上面任何「针对模型 markdown 输出」的后处理触碰。
    if (!isUser && displayMarkdown) {
      await this.renderDisplayBlock(contentDiv, displayMarkdown);
    }
    if (!isUser && attachments?.length) {
      this.appendAttachments(messageDiv, attachments);
    }
    // 正文 / 展示块 / 附件可能异步追加；在完整渲染后再次定位，避免只滚到空消息块顶部。
    messageDiv.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }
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
  private bindCopyButtons(container: Element): void {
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

  /**
   * 渲染宿主生成的结构化 markdown 展示块（数据旁路通道）。
   *
   * 安全边界：displayMarkdown 不是模型输出，而是宿主用固定骨架 + 逐项转义过的
   * 外部字段拼成的可信 markdown（见 DisplayJsonListPrimitive 的 cell / safeHttpUrl）。
   * 这与「助手文本先过 safeReply 再交给 marked」是同一套模型：交给 marked/innerHTML
   * 之前，不可信部分已由宿主转义。因此这里不重复 safeReply（那会把列表 / 表格骨架也毁掉），
   * 也绝不接受来自模型回复文本的任何内容走这条通道。失败时降级为 textContent 纯文本。
   * 复用既有 .markdown-content 列表 / 表格样式，无需新增 CSS。
   */
  private async renderDisplayBlock(contentDiv: HTMLElement, md: string): Promise<void> {
    try {
      const { marked } = await import('marked');
      marked.setOptions({ breaks: true, gfm: true });
      const htmlContent = await marked.parse(md);
      const block = document.createElement('div');
      block.className = 'markdown-content display-block';
      block.innerHTML = htmlContent;
      // 展示块里的 http(s) 链接走宿主校验过的绝对 URL；聊天页是单页应用，
      // 同窗口跳走会丢掉会话视图，因此统一新窗口 + noopener/noreferrer。
      block.querySelectorAll<HTMLAnchorElement>('a[href^="http://"], a[href^="https://"]')
        .forEach((a) => {
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
        });
      contentDiv.appendChild(block);
    } catch {
      const block = document.createElement('div');
      block.className = 'display-block';
      block.textContent = md;
      contentDiv.appendChild(block);
    }
  }

  private async renderMarkdownContent(
    contentDiv: HTMLElement,
    text: string,
    useTypewriter: boolean
  ): Promise<void> {
    try {
      const { marked } = await import('marked');
      // 配置 marked 正确处理换行
      marked.setOptions({
        breaks: true,
        gfm: true,
      });
      
      const htmlContent = await marked.parse(text);
      const textDiv = document.createElement('div');
      textDiv.className = 'markdown-content';
      contentDiv.appendChild(textDiv);
      
      if (useTypewriter) {
        await typewriterEffectHTML(textDiv, htmlContent, { speed: 30 });
      } else {
        textDiv.innerHTML = htmlContent;
      }
      
      // 注意：不在 renderMarkdownContent 中处理 taskId 链接
      // 因为打字机效果是异步的，处理时机不对
      // taskId 链接处理移到 renderMessage 方法中
    } catch (error) {
      contentDiv.appendChild(document.createTextNode(text));
    }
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
              this.handleTaskIdClick(taskId);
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

  /**
   * 在顶部插入消息（用于向上滚动加载历史消息）
   */
  async prependMessage(
    text: string,
    isUser: boolean,
    intent?: string | null,
    entities?: Record<string, any> | null,
    actionUrl?: string,
    actionText?: string,
    taskId?: string,
    timestamp?: number,
    variant?: 'chat',
    messageId?: string,
  ): Promise<void> {
    const chatContainer = document.getElementById('chatContainer');
    if (!chatContainer) return;
    
    const messageDiv = document.createElement('div');
    // variant 仅为兼容旧历史数据保留：chat 不再有专属样式，统一按普通消息块渲染
    messageDiv.className = `message ${isUser ? 'user' : 'assistant'}`;
    this.lastRenderedMessage = messageDiv;
    const messageActions = this.attachMessageActions(messageDiv, text, isUser, timestamp, true, messageId);
    this.bindDeleteIdentity(messageDiv, text, isUser, timestamp, messageId);
    
    if (taskId) {
      messageDiv.setAttribute('data-task-id', taskId);
    }
    
    const contentDiv = document.createElement('div');
    contentDiv.className = 'message-content';
    if (text.includes('\n')) {
      contentDiv.classList.add('multi-line');
    }
    
    // 功能意图徽章照旧；chat 不在 INTENT_CONFIG 里，统一用「聊天」标签（兼容旧历史数据）
    if (intent && !isUser) {
      const badge = document.createElement('span');
      badge.className = 'intent-badge';
      badge.textContent = intent === 'chat'
        ? CHAT_INTENT_LABEL
        : (INTENT_CONFIG[intent]?.name || intent);
      contentDiv.appendChild(badge);
    }
    // variant='chat' 只用于显示：给普通消息块加「聊天」意图标识，不改消息块样式
    // （不重复画：上面 intent==='chat' 已经画过）
    if (!isUser && variant === 'chat' && intent !== 'chat') {
      const badge = document.createElement('span');
      badge.className = 'intent-badge';
      badge.textContent = CHAT_INTENT_LABEL;
      contentDiv.appendChild(badge);
    }
    
    if (entities && Object.keys(entities).length > 0) {
      const entityDiv = document.createElement('div');
      entityDiv.className = 'entity-list';
      entityDiv.innerHTML = '<strong>识别参数：</strong>';
      for (const [key, value] of Object.entries(entities)) {
        if (key === 'text') continue;
        const item = document.createElement('div');
        item.className = 'entity-item';
        const displayValue = this.formatEntityValue(key, value);
        item.innerHTML = `<strong>${key}:</strong> ${displayValue}`;
        entityDiv.appendChild(item);
      }
      if (entityDiv.children.length > 1) {
        contentDiv.appendChild(entityDiv);
      }
    }
    
    const messageBody = document.createElement('div');
    messageBody.className = 'message-body';
    messageBody.appendChild(contentDiv);
    messageDiv.appendChild(messageBody);
    
    // 显示消息时间
    const displayTimestamp = timestamp ?? Date.now();
    const timeDiv = document.createElement('div');
    timeDiv.className = 'message-time';
    const timeLabel = document.createElement('span');
    timeLabel.textContent = this.formatTime(displayTimestamp);
    timeDiv.append(timeLabel, messageActions);
    messageBody.appendChild(timeDiv);
    
    // 插入到第一条消息之前（状态提示之后）
    const firstMessage = chatContainer.querySelector('.message');
    if (firstMessage) {
      chatContainer.insertBefore(messageDiv, firstMessage);
    } else {
      chatContainer.appendChild(messageDiv);
    }
    
    if (!isUser) {
      // 历史消息不用打字机效果，直接渲染
      await this.renderMarkdownContent(contentDiv, text, false);
      this.beautifyContent(contentDiv);
      this.processTaskIdLinks(contentDiv);
      this.processScheduleDeleteLinks(contentDiv);
    } else {
      this.renderUserMessage(contentDiv, text);
      this.processTaskIdLinks(contentDiv);
    }
    
    if (actionUrl && actionText) {
      const actionBtn = document.createElement('a');
      actionBtn.className = 'action-btn';
      actionBtn.href = this.resolvePath(actionUrl);
      actionBtn.textContent = actionText;
      contentDiv.appendChild(actionBtn);
    }
  }

  /**
   * 格式化时间戳为显示文本
   */
  private formatTime(timestamp: number): string {
    const date = new Date(timestamp);
    const now = new Date();
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    const timeStr = `${hh}:${mm}`;

    // 判断是否同一天
    const isSameDay = date.toDateString() === now.toDateString();
    if (isSameDay) {
      return timeStr;
    }

    // 昨天判断
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const isYesterday = date.toDateString() === yesterday.toDateString();
    if (isYesterday) {
      return `昨天 ${timeStr}`;
    }

    // 同年
    const isSameYear = date.getFullYear() === now.getFullYear();
    if (isSameYear) {
      return `${date.getMonth() + 1}月${date.getDate()}日 ${timeStr}`;
    }

    // 往年
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${timeStr}`;
  }

  /** 实时过程块状态；一次 Agent turn 一个实例，clearMessages 时清空 */
  private pluginTraceView: {
    wrapper: HTMLElement;
    summary: HTMLElement;
    summaryText: HTMLElement;
    upgradeButton: HTMLButtonElement | null;
    list: HTMLElement;
    count: number;
    failed: number;
    /** 标题前缀；插件调试与网络访问过程各自区分 */
    title: string;
  } | null = null;

  /** 当前弹层正在查看的步骤；同一工具步骤完成时原位刷新详情。 */
  private activeTraceDetailKey: string | null = null;
  /** 当前弹层可浏览的步骤（仅所属过程块内）与当前位置。 */
  private traceDetailSteps: PluginTraceStep[] = [];
  private traceDetailIndex = -1;
  private traceDetailList: HTMLElement | null = null;

  private traceDetailKey(step: PluginTraceStep): string {
    return `${step.source}:${step.attempt}:${step.phase}:${step.toolName ?? ''}`;
  }

  private renderTraceDetail(step: PluginTraceStep): void {
    const modal = document.getElementById('pluginTraceDetailModal');
    const title = modal?.querySelector<HTMLElement>('[data-trace-detail-title]');
    const status = modal?.querySelector<HTMLElement>('[data-trace-detail-status]');
    const args = modal?.querySelector<HTMLElement>('[data-trace-detail-arguments]');
    const result = modal?.querySelector<HTMLElement>('[data-trace-detail-result]');
    const detail = modal?.querySelector<HTMLElement>('[data-trace-detail-description]');
    const code = modal?.querySelector<HTMLElement>('[data-trace-detail-code]');
    const argsSection = modal?.querySelector<HTMLElement>('[data-trace-detail-arguments-section]');
    const resultSection = modal?.querySelector<HTMLElement>('[data-trace-detail-result-section]');
    const codeSection = modal?.querySelector<HTMLElement>('[data-trace-detail-code-section]');
    if (!modal || !title || !status || !args || !result || !detail || !code || !argsSection || !resultSection || !codeSection) return;
    const sourceLabel = step.source === 'plugin' ? '插件' : '网络';
    title.textContent = `${sourceLabel} · 第 ${step.attempt} 轮 · ${step.phase}`;
    const toolLabel = modal.querySelector<HTMLElement>('[data-trace-detail-tool]');
    if (toolLabel) toolLabel.textContent = step.toolName ?? '';
    const duration = step.durationMs === undefined ? '' : ` · ${(step.durationMs / 1000).toFixed(2)} 秒`;
    status.textContent = (step.status === 'running' ? '执行中' : (step.ok ? '执行完成' : '执行失败')) + duration;
    status.className = `plugin-trace-modal__status${step.status === 'running' ? ' is-running' : step.ok ? ' is-ok' : ' is-fail'}`;
    args.textContent = step.arguments ?? '';
    result.textContent = step.observation ?? '';
    detail.textContent = step.detail;
    code.textContent = step.code ?? '';
    argsSection.hidden = !step.arguments;
    resultSection.hidden = !step.observation;
    codeSection.hidden = !step.code;
    this.updateTraceDetailNavigation();
  }

  private isTraceDetailOpen(): boolean {
    return document.getElementById('pluginTraceDetailModal')?.classList.contains('is-open') ?? false;
  }

  private closeTraceDetail(): void {
    document.getElementById('pluginTraceDetailModal')?.classList.remove('is-open');
    this.activeTraceDetailKey = null;
    this.traceDetailSteps = [];
    this.traceDetailIndex = -1;
    this.traceDetailList = null;
  }

  /** 同步上一条/下一条按钮、位置计数；切换详情后内容区回到顶部。 */
  private updateTraceDetailNavigation(): void {
    const modal = document.getElementById('pluginTraceDetailModal');
    if (!modal) return;
    const prev = modal.querySelector<HTMLButtonElement>('[data-trace-detail-prev]');
    const next = modal.querySelector<HTMLButtonElement>('[data-trace-detail-next]');
    const position = modal.querySelector<HTMLElement>('[data-trace-detail-position]');
    const total = this.traceDetailSteps.length;
    if (prev) prev.disabled = this.traceDetailIndex <= 0;
    if (next) next.disabled = this.traceDetailIndex < 0 || this.traceDetailIndex >= total - 1;
    if (position) position.textContent = total > 0 ? `${this.traceDetailIndex + 1} / ${total}` : '';
  }

  private showTraceDetailAt(index: number): void {
    const step = this.traceDetailSteps[index];
    if (!step) return;
    this.traceDetailIndex = index;
    this.activeTraceDetailKey = this.traceDetailKey(step);
    this.renderTraceDetail(step);
    const body = document.querySelector<HTMLElement>('#pluginTraceDetailModal .plugin-trace-modal__body');
    if (body) body.scrollTop = 0;
  }

  private openTraceDetail(step: PluginTraceStep, list?: HTMLElement): void {
    let modal = document.getElementById('pluginTraceDetailModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'pluginTraceDetailModal';
      modal.className = 'plugin-trace-modal';
      modal.innerHTML = `
        <section class="plugin-trace-modal__panel" role="dialog" aria-modal="true" aria-labelledby="pluginTraceDetailHeading">
          <header class="plugin-trace-modal__header">
            <div><div id="pluginTraceDetailHeading">访问详情</div><div class="plugin-trace-modal__subtitle" data-trace-detail-title></div><div class="plugin-trace-modal__subtitle" data-trace-detail-tool></div></div>
            <div class="plugin-trace-modal__header-right"><span data-trace-detail-status></span><div class="plugin-trace-modal__nav"><button type="button" class="plugin-trace-modal__nav-btn" data-trace-detail-prev aria-label="上一条详情" title="上一条详情"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"></path></svg></button><span class="plugin-trace-modal__position" data-trace-detail-position></span><button type="button" class="plugin-trace-modal__nav-btn" data-trace-detail-next aria-label="下一条详情" title="下一条详情"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"></path></svg></button></div><button type="button" class="plugin-trace-modal__close" aria-label="关闭详情">×</button></div>
          </header>
          <div class="plugin-trace-modal__body">
            <section><h4>执行说明</h4><pre data-trace-detail-description></pre></section>
            <section data-trace-detail-arguments-section><h4>调用参数</h4><pre data-trace-detail-arguments></pre></section>
            <section data-trace-detail-result-section><h4>执行结果 / 返回内容</h4><pre data-trace-detail-result></pre></section>
            <section data-trace-detail-code-section><h4>代码</h4><pre data-trace-detail-code></pre></section>
          </div>
        </section>`;
      document.body.appendChild(modal);
      const close = (): void => this.closeTraceDetail();
      modal.addEventListener('click', (event) => { if (event.target === modal) close(); });
      modal.querySelector('.plugin-trace-modal__close')?.addEventListener('click', close);
      modal.querySelector('[data-trace-detail-prev]')?.addEventListener('click', () => {
        this.showTraceDetailAt(this.traceDetailIndex - 1);
      });
      modal.querySelector('[data-trace-detail-next]')?.addEventListener('click', () => {
        this.showTraceDetailAt(this.traceDetailIndex + 1);
      });
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && modal?.classList.contains('is-open')) close();
      });
    }
    const rows = list ? Array.from(list.querySelectorAll<HTMLElement>('.plugin-trace__step')) : [];
    const clickedIndex = rows.findIndex((row) => this.traceStepByRow.get(row) === step);
    this.traceDetailList = clickedIndex >= 0 ? list ?? null : null;
    this.traceDetailSteps = clickedIndex >= 0
      ? rows.map((row) => this.traceStepByRow.get(row)).filter((item): item is PluginTraceStep => Boolean(item))
      : [step];
    this.showTraceDetailAt(clickedIndex >= 0 ? clickedIndex : 0);
    modal.classList.add('is-open');
  }

  /** 步骤行 → 最新步骤数据；弹层翻页与执行中步骤完成后同步刷新共用。 */
  private traceStepByRow = new WeakMap<HTMLElement, PluginTraceStep>();

  /** 生成一行步骤 DOM（实时与全量两种模式共用） */
  private buildTraceStepRow(step: PluginTraceStep): HTMLElement {
    const row = document.createElement('div');
    row.className = `plugin-trace__step${step.ok ? '' : ' plugin-trace__step--fail'}${step.status === 'running' ? ' plugin-trace__step--running' : ''}`;
    row.tabIndex = 0;
    row.setAttribute('role', 'button');
    row.setAttribute('aria-label', `查看 ${step.toolName ?? step.phase} 详情`);
    const open = (): void => {
      const current = this.traceStepByRow.get(row) ?? step;
      this.openTraceDetail(current, row.closest<HTMLElement>('.plugin-trace__list') ?? undefined);
    };
    row.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('button, .plugin-trace__code')) return;
      open();
    });
    row.addEventListener('keydown', (event) => {
      if (event.target !== row) return;
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); }
    });
    this.traceStepByRow.set(row, step);

    const head = document.createElement('div');
    head.className = 'plugin-trace__head';
    const tag = document.createElement('span');
    tag.className = 'plugin-trace__tag';
    const sourceLabel = step.source === 'plugin' ? '插件'
      : '网络';
    tag.textContent = `[${sourceLabel} · 第 ${step.attempt} 轮 · ${step.phase}]`;
    const flag = document.createElement('span');
    flag.className = 'plugin-trace__flag';
    flag.textContent = step.status === 'running' ? '…' : (step.ok ? '✓' : '✗');
    head.appendChild(tag);
    head.appendChild(flag);
    row.appendChild(head);

    const detail = document.createElement('div');
    detail.className = 'plugin-trace__detail';
    detail.textContent = step.detail;
    row.appendChild(detail);

    if (step.code !== undefined && step.code.trim()) {
      const codeDetails = document.createElement('details');
      codeDetails.className = 'plugin-trace__code';
      const codeSummary = document.createElement('summary');
      codeSummary.textContent = '查看本轮代码';
      codeDetails.appendChild(codeSummary);

      const tools = document.createElement('div');
      tools.className = 'plugin-trace__tools';
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'copy-btn';
      copyBtn.textContent = '复制本轮代码';
      copyBtn.setAttribute('data-copy', step.code);
      tools.appendChild(copyBtn);
      codeDetails.appendChild(tools);

      const pre = document.createElement('pre');
      pre.className = 'plugin-trace__pre';
      pre.textContent = step.code; // 完整源码，textContent 防注入
      codeDetails.appendChild(pre);
      row.appendChild(codeDetails);
    }
    return row;
  }

  private setTraceSummary(
    view: { summary: HTMLElement; summaryText: HTMLElement; count: number; failed: number; title: string },
    running: boolean,
    canceled = false,
  ): void {
    const failedPart = view.failed ? `，${view.failed} 步失败` : '';
    const state = running ? ' · 进行中…' : canceled ? ' · 已结束' : (view.failed ? '' : ' · 完成');
    view.summaryText.textContent = `${view.title}（${view.count} 步${failedPart}${state}）`;
  }

  /**
   * 开启实时过程块：立即在对话流里插入一个可展开的占位块，
   * 之后每产生一步就 append 一行 —— 用户能看到过程逐条出现，而非全部干完才列出。
   *
   * 契约：纯展示、不写会话历史；全程 textContent/createElement，绝不把 LLM 文本交给 innerHTML。
   */
  beginPluginTrace(title?: string, onTaskUpgrade?: () => void): boolean {
    const chatContainer = document.getElementById('chatContainer');
    if (!chatContainer) return false;
    // 上一轮遗留的块先收尾，避免同页出现两个进行中状态
    if (this.pluginTraceView) this.finishPluginTrace(true);
    // 新一轮过程块开始，旧弹层的浏览列表不再对应当前块
    this.closeTraceDetail();

    const wrapper = document.createElement('div');
    wrapper.className = 'plugin-trace';
    const details = document.createElement('details');
    details.className = 'plugin-trace__details';
    // 实时进行中默认展开，让用户不用手动点就能看到逐条进度；收尾后仍可手动折叠
    details.open = true;
    const summary = document.createElement('summary');
    summary.className = 'plugin-trace__summary';
    const summaryText = document.createElement('span');
    summaryText.className = 'plugin-trace__summary-text';
    summary.appendChild(summaryText);
    let upgradeButton: HTMLButtonElement | null = null;
    if (onTaskUpgrade) {
      upgradeButton = document.createElement('button');
      upgradeButton.type = 'button';
      upgradeButton.className = 'plugin-trace__upgrade';
      upgradeButton.textContent = '↗';
      upgradeButton.title = '升级为任务';
      upgradeButton.setAttribute('aria-label', '升级为任务');
      upgradeButton.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (upgradeButton!.disabled) return;
        upgradeButton!.disabled = true;
        upgradeButton!.textContent = '…';
        upgradeButton!.title = '升级请求已发送，等待模型生成并保存计划';
        try { onTaskUpgrade(); } catch {
          upgradeButton!.disabled = false;
          upgradeButton!.textContent = '↗';
          upgradeButton!.title = '升级为任务';
        }
      });
      summary.appendChild(upgradeButton);
    }
    details.appendChild(summary);
    const list = document.createElement('div');
    list.className = 'plugin-trace__list';
    details.appendChild(list);
    wrapper.appendChild(details);

    // 插到 typing 指示器之前（若有），保证「过程 → 打字中 → 主回复」顺序自然
    const typing = document.getElementById('typingIndicator');
    if (typing && typing.parentElement === chatContainer) {
      chatContainer.insertBefore(wrapper, typing);
    } else {
      chatContainer.appendChild(wrapper);
    }

    this.pluginTraceView = {
      wrapper, summary, summaryText, upgradeButton, list, count: 0, failed: 0,
      title: title ?? '🔧 插件调试过程',
    };
    this.setTraceSummary(this.pluginTraceView, true);
    return true;
  }

  setPluginTraceTaskMode(): void {
    const button = this.pluginTraceView?.upgradeButton;
    if (!button) return;
    button.disabled = true;
    button.textContent = '✓';
    button.title = '当前已是任务模式';
    button.setAttribute('aria-label', '当前已是任务模式');
  }

  private updateUpgradeButtonState(step: PluginTraceStep, button: HTMLButtonElement | null): void {
    if (step.phase !== 'observe' || !button) return;
    if (step.detail.includes('已经处于任务模式')) {
      button.disabled = true;
      button.textContent = '✓';
      button.title = '当前已是任务模式';
      return;
    }
    if (button.textContent !== '…') return;
    if (step.toolName === 'task_plan_save' && step.ok) {
      button.textContent = '✓';
      button.title = '任务计划已生成并保存';
    } else if ((step.toolName === 'task_plan_save' && !step.ok) || (!step.ok && step.detail.includes('任务升级失败'))) {
      button.textContent = '!';
      button.title = `任务计划保存失败：${step.detail}`;
    }
  }

  /**
   * 过程块更新后的自动跟随：过程块内部滚到底部，外层仍保持等待/进度提示条可见。
   * 两层滚动互不替代：只滚步骤行会挤掉提示条，只滚提示条则看不到最新步骤。
   */
  private scrollAfterPluginTraceUpdate(view: { list: HTMLElement }, row: HTMLElement): void {
    // .plugin-trace__list 自身有 max-height + overflow-y:auto，先把最新步骤带进它的可视区
    view.list.scrollTop = view.list.scrollHeight;
    const chatContainer = document.getElementById('chatContainer');
    const anchor = ['outputProgressIndicator', 'typingIndicator']
      .map((id) => document.getElementById(id))
      .find((node): node is HTMLElement => Boolean(node && node.parentElement === chatContainer && node.style.display !== 'none'));
    (anchor ?? row).scrollIntoView({ behavior: 'smooth', block: 'end' });
  }

  /** 实时追加一步；没有开启过程块时静默忽略（纯展示，不抛错） */
  appendPluginTraceStep(step: PluginTraceStep): void {
    const view = this.pluginTraceView;
    if (!view || !view.wrapper.isConnected) return;
    this.updateUpgradeButtonState(step, view.upgradeButton);
    const row = this.buildTraceStepRow(step);
    view.list.appendChild(row);
    if (this.isTraceDetailOpen() && this.traceDetailList === view.list) {
      this.traceDetailSteps.push(step);
      this.updateTraceDetailNavigation();
    }
    // 复制按钮复用既有 clipboard / execCommand 兜底逻辑（只绑定新行）
    this.bindCopyButtons(row);
    view.count++;
    if (!step.ok) view.failed++;
    this.setTraceSummary(view, true);
    // 只在用户没有手动折叠时自动滚动，避免打断查看历史步骤
    const details = view.wrapper.querySelector('details');
    if (details?.open) this.scrollAfterPluginTraceUpdate(view, row);
  }

  /** 将最后一条执行中步骤替换为最终结果，不额外增加步骤计数。 */
  updateLastPluginTraceStep(step: PluginTraceStep): void {
    const view = this.pluginTraceView;
    const previous = view?.list.lastElementChild as HTMLElement | null | undefined;
    if (!view || !previous || !view.wrapper.isConnected) return;
    this.updateUpgradeButtonState(step, view.upgradeButton);
    if (previous.classList.contains('plugin-trace__step--fail')) view.failed--;
    const completed = { ...step, status: 'complete' as const };
    const row = this.buildTraceStepRow(completed);
    previous.replaceWith(row);
    this.bindCopyButtons(row);
    if (this.isTraceDetailOpen() && this.traceDetailList === view.list) {
      const index = view.list.querySelectorAll('.plugin-trace__step').length - 1;
      if (index >= 0 && index < this.traceDetailSteps.length) {
        this.traceDetailSteps[index] = completed;
        if (index === this.traceDetailIndex) this.renderTraceDetail(completed);
      }
    } else if (this.activeTraceDetailKey === this.traceDetailKey(step)) {
      this.renderTraceDetail(completed);
    }
    if (!step.ok) view.failed++;
    this.setTraceSummary(view, true);
    const details = view.wrapper.querySelector('details');
    if (details?.open) this.scrollAfterPluginTraceUpdate(view, row);
  }

  /** 收尾：标题定稿、默认折叠回去（保留可展开）、进行中标记清除 */
  finishPluginTrace(ok: boolean, canceled = false): void {
    const view = this.pluginTraceView;
    if (!view) return;
    const details = view.wrapper.querySelector('details');
    if (details) details.open = false;
    this.setTraceSummary(view, false, canceled);
    if (view.upgradeButton) {
      view.upgradeButton.disabled = true;
      if (view.upgradeButton.textContent === '…') {
        view.upgradeButton.textContent = '!';
        view.upgradeButton.title = '升级请求未完成';
      }
    }
    if (canceled) view.wrapper.classList.add('plugin-trace--cancelled');
    else if (!ok) view.wrapper.classList.add('plugin-trace--failed');
    this.pluginTraceView = null;
  }

  /**
   * 全量渲染（可选实现，兼容旧行为 / 无实时能力时兜底）：
   * 一次性把已有步骤列进一个默认折叠的块。
   */
  async renderPluginTrace(steps: PluginTraceStep[], title?: string): Promise<void> {
    if (!steps || steps.length === 0) return;
    if (!this.beginPluginTrace(title)) return;
    for (const step of steps) this.appendPluginTraceStep(step);
    const failed = steps.filter((s) => !s.ok).length;
    this.finishPluginTrace(failed === 0);
  }

  showTyping(): void {
    const chatContainer = document.getElementById('chatContainer');
    if (!chatContainer) return;
    // Same turn may enter waiting state repeatedly; reuse one node to avoid duplicate IDs.
    const existingNodes = Array.from(document.querySelectorAll<HTMLElement>('#typingIndicator'));
    if (existingNodes.length > 0) {
      // 若旧版本已留下重复节点，保留最新可见节点并清理旧节点。
      const existing = existingNodes[existingNodes.length - 1]!;
      for (const stale of existingNodes.slice(0, -1)) stale.remove();
      existing.style.display = 'flex';
      return;
    }
    const typingDiv = document.createElement('div');
    typingDiv.id = 'typingIndicator';
    typingDiv.className = 'typing-indicator';
    typingDiv.innerHTML = `
      <div class="message-avatar">🤖</div>
      <div class="typing-label">正在准备回复</div>
      <div class="typing-dots">
        <div class="typing-dot"></div>
        <div class="typing-dot"></div>
        <div class="typing-dot"></div>
      </div>
    `;
    chatContainer.appendChild(typingDiv);
    typingDiv.style.display = 'flex';
    typingDiv.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }
  showOutputProgress(label: string): void {
    const chatContainer = document.getElementById('chatContainer');
    if (!chatContainer) return;
    let progress = document.getElementById('outputProgressIndicator');
    if (!progress) {
      progress = document.createElement('div');
      progress.id = 'outputProgressIndicator';
      progress.className = 'typing-indicator output-progress-indicator';
      const avatar = document.createElement('div');
      avatar.className = 'message-avatar';
      avatar.textContent = '📄';
      const status = document.createElement('div');
      status.className = 'typing-label';
      progress.append(avatar, status);
      chatContainer.appendChild(progress);
    }
    const status = progress.querySelector<HTMLElement>('.typing-label');
    if (status) status.textContent = label;
    progress.style.display = 'flex';
    progress.scrollIntoView({ behavior: 'auto', block: 'end' });
  }

  hideOutputProgress(): void {
    document.getElementById('outputProgressIndicator')?.remove();
  }

  hideTyping(): void {
    // Remove any duplicate nodes left by an older page instance.
    document.querySelectorAll('#typingIndicator').forEach((typingDiv) => typingDiv.remove());
  }
  clearMessages(): void {
    this.lastRenderedMessage = null;
    this.activeStreamingMessage = null;
    this.closeTraceDetail();
    const chatContainer = document.getElementById('chatContainer');
    if (chatContainer) {
      // 保留状态提示
      const status = chatContainer.querySelector('.status');
      chatContainer.innerHTML = '';
      if (status) {
        chatContainer.appendChild(status);
      }
    }
  }
  /**
   * 格式化实体值
   * 如果是URL，缩短显示并转为链接
   * 如果是长文本（如 SGF、URL、文本），截断显示
   */
  private formatEntityValue(key: string, value: any): string {
    if (typeof value !== 'string') {
      return String(value);
    }
    
    // 统一处理所有长参数值（手机屏幕宽度有限）
    const MAX_DISPLAY_LENGTH = 30;
    
    // 检查是否是URL
    if (this.isUrl(value)) {
      const displayText = this.shortenUrl(value);
      // lib:// / katago:// 是内置棋谱库协议，不是可跳转的外链，只做文字展示
      if (isLibUrl(value) || isKatagoUrl(value)) {
        return `<span style="color: #667eea;">${displayText}</span>`;
      }
      return `<a href="${value}" target="_blank" style="color: #667eea; text-decoration: none;">${displayText}</a>`;
    }
    
    // 截断长文本
    if (value.length > MAX_DISPLAY_LENGTH) {
      return value.substring(0, MAX_DISPLAY_LENGTH) + '...';
    }
    
    return value;
  }
  /**
   * 检查是否是URL（在线链接 + 内置棋谱库 lib:// / katago://）
   */
  private isUrl(text: string): boolean {
    return text.startsWith('http://') || text.startsWith('https://') || text.startsWith('lib://') || text.startsWith('katago://');
  }
  /**
   * 缩短URL显示
   */
  private shortenUrl(url: string): string {
    // 内置棋谱库链接：用可读描述代替裸 URL
    if (isLibUrl(url)) {
      return describeLibUrl(url);
    }
    // KataGo 归档链接：同样用可读描述代替裸 URL
    if (isKatagoUrl(url)) {
      return describeKatagoUrl(url);
    }
    try {
      const urlObj = new URL(url);
      const domain = urlObj.hostname;
      const path = urlObj.pathname;
      // 如果路径很短，显示完整路径
      if (path.length <= 20) {
        return `${domain}${path}`;
      }
      // 否则截断路径
      return `${domain}${path.substring(0, 15)}...`;
    } catch {
      // 解析失败，返回原始URL（如果太长则截断）
      if (url.length <= 30) {
        return url;
      }
      return url.substring(0, 25) + '...';
    }
  }
  
  /**
   * 格式化用户消息（限制显示长度）
   */
  private formatUserMessage(text: string): string {
    const MAX_DISPLAY_LENGTH = 200;  // 用户消息最大显示长度
    
    if (text.length > MAX_DISPLAY_LENGTH) {
      return text.substring(0, MAX_DISPLAY_LENGTH) + '...';
    }
    
    return text;
  }
  
  /**
   * 同步消息内容到视图（DOM）
   * 
   * 用于定时器将聊天记录中的内容同步到视图层
   * 
   * @param taskId 任务 ID
   * @param content 消息内容（markdown 格式）
   */
  syncMessageContent(taskId: string, content: string): void {
    const messageBlock = document.querySelector(`.message.assistant[data-task-id="${taskId}"]`);
    
    if (!messageBlock) {
      // DOM 节点不存在，可能还没渲染好，下次重试
      return;
    }
    
    const contentDiv = messageBlock.querySelector('.message-content');
    if (!contentDiv) {
      return;
    }
    
    // 检查是否需要更新：比较存储的 markdown 内容
    const currentMarkdown = contentDiv.getAttribute('data-markdown-content');
    if (currentMarkdown === content) {
      // 内容相同，不需要更新
      return;
    }
    
    // 保留意图徽章和参数列表
    const intentBadge = contentDiv.querySelector('.intent-badge');
    const entityList = contentDiv.querySelector('.entity-list');
    
    // 重新构造消息内容
    let newContent = '';
    
    if (intentBadge) {
      newContent += `<span class="intent-badge">${intentBadge.textContent || ''}</span>`;
    }
    
    if (entityList) {
      newContent += entityList.outerHTML;
    }
    
    // 添加新的内容
    newContent += `<div class="markdown-content"></div>`;
    
    // 更新 DOM
    contentDiv.innerHTML = newContent;
    
    // 存储 markdown 内容，用于下次比较
    contentDiv.setAttribute('data-markdown-content', content);
    if (content.includes('\n')) {
      contentDiv.classList.add('multi-line');
    }
    
    // 渲染 markdown 内容
    const markdownDiv = contentDiv.querySelector('.markdown-content');
    if (markdownDiv) {
      import('marked').then(async ({ marked }) => {
        marked.setOptions({
          breaks: true,
          gfm: true,
        });
        
        markdownDiv.innerHTML = await marked.parse(content);
        
        // 美化内容
        this.beautifyContent(contentDiv);
        
        // 滚动到消息块
        messageBlock.scrollIntoView({ behavior: 'smooth', block: 'end' });
      });
    }
  }
  
  /**
   * 处理 taskId 点击事件
   */
  private handleTaskIdClick(taskId: string): void {
    // 触发自定义事件，让 AssistantUseCase 处理
    const event = new CustomEvent('taskIdClick', { 
      detail: { taskId },
      bubbles: true 
    });
    document.dispatchEvent(event);
  }
  
  /**
   * 处理取消任务点击事件
   */
  private handleCancelTaskClick(taskId: string): void {
    // 触发自定义事件，让 AssistantUseCase 处理
    const event = new CustomEvent('cancelTaskClick', { 
      detail: { taskId },
      bubbles: true 
    });
    document.dispatchEvent(event);
  }
  
  /**
   * 添加取消任务按钮
   */
  public addCancelButton(taskId: string): void {
    const chatContainer = document.getElementById('chatContainer');
    if (!chatContainer) return;
    
    const lastMessage = chatContainer.lastElementChild as HTMLElement;
    if (!lastMessage) return;
    
    const contentDiv = lastMessage.querySelector('.message-content');
    if (!contentDiv) return;
    
    const cancelButton = document.createElement('button');
    cancelButton.className = 'cancel-task-btn';
    cancelButton.textContent = '取消任务';
    cancelButton.setAttribute('data-task-id', taskId);
    cancelButton.style.cssText = 'margin-top: 12px; padding: 8px 16px; background: #f44336; color: white; border: none; border-radius: 4px; cursor: pointer; font-size: 14px;';
    
    cancelButton.addEventListener('click', (e) => {
      e.preventDefault();
      const taskId = (e.target as HTMLElement).getAttribute('data-task-id');
      if (taskId) {
        this.handleCancelTaskClick(taskId);
      }
    });
    
    contentDiv.appendChild(cancelButton);
  }
  showCountdownJump(jumpUrl: string, countdown: number, onCancel: () => void): void {
    const countdownDiv = document.createElement('div');
    countdownDiv.className = 'countdown-banner';
    countdownDiv.style.cssText = 'background: #f0f0f0; padding: 12px; border-radius: 8px; margin-top: 10px; border: 1px solid #e0e0e0;';
    countdownDiv.innerHTML = `
      <div style="display: flex; align-items: center; gap: 8px; white-space: nowrap;">
        <span style="color: #666; font-size: 13px;">
          <span id="countdownNumber" style="color: #667eea; font-weight: 600;">${countdown}</span> 秒后自动跳转
        </span>
        <button id="cancelBtn" style="background: transparent; border: none; cursor: pointer; font-size: 16px; padding: 0; line-height: 1;" title="取消">❌</button>
      </div>
    `;
    const chatContainer = document.getElementById('chatContainer');
    if (chatContainer) {
      const lastMessage = chatContainer.lastElementChild as HTMLElement;
      if (lastMessage) {
        const contentDiv = lastMessage.querySelector('.message-content');
        if (contentDiv) {
          contentDiv.appendChild(countdownDiv);
          contentDiv.classList.add('multi-line');
        }
        lastMessage.scrollIntoView({ behavior: 'smooth', block: 'end' });
      }
    }
    let cancelled = false;
    const countdownInterval = setInterval(() => {
      countdown--;
      const countdownNumber = document.getElementById('countdownNumber');
      if (countdownNumber) {
        countdownNumber.textContent = String(countdown);
      }
      if (countdown <= 0 && !cancelled) {
        clearInterval(countdownInterval);
        countdownDiv.remove(); // 跳转前删除提示栏
        window.location.href = this.resolvePath(jumpUrl);
      }
    }, 1000);
    const cancelBtn = document.getElementById('cancelBtn');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', () => {
        cancelled = true;
        clearInterval(countdownInterval);
        countdownDiv.remove();
        onCancel();
      });
    }
  }
}
