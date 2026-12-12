/**
 * 会话恢复、历史管理、导出/清空与会话标题。
 */
import type { ChatHistoryManager, ChatMessage, ChatSession } from '../../../../../../application/assistant/ChatHistoryManager';
import type { AssistantRenderer } from '../AssistantRenderer';
import type { WebDialog } from '../../../components/Dialog';
import type { WebFileExporter } from '../../../../../../infrastructure/utils/export/WebFileExporter';
import type { KvKit } from '../../../../../../application/skill/kv/KvKit';
import type { MemorySessionBindingStore } from '../../../../../../infrastructure/memory/MemorySessionBindingStore';
import type { ChatAttachmentController } from './ChatAttachmentController';
import type { ChatRoleController } from './ChatRoleController';
import { clampTitle } from '../../../../../../application/chat/SessionTitle';
import { DEFAULT_ROLE_ID, ROLE_STORAGE_KEY, getRole, parseRoleId } from '../../../../../../application/chat/ChatRole';
import { LAST_SESSION_KEY } from './ChatPageUtils';

export interface ChatSessionControllerDeps {
  getHistory: () => ChatHistoryManager;
  renderer: AssistantRenderer;
  dialog: WebDialog;
  exporter: WebFileExporter;
  attachments: ChatAttachmentController;
  roles: ChatRoleController;
  getKvKit: () => KvKit | undefined;
  getMemoryBindings: () => MemorySessionBindingStore | undefined;
  toggleMenu: (force?: boolean) => void;
  syncReadyState: () => void;
  abortCurrentResponse: () => void;
  clearPendingFiles: () => void;
  formatTime: (timestamp: number) => string;
  escapeHtml: (value: string) => string;
}

export class ChatSessionController {
  private renderSessionSequence = 0;
  private sessionSelectionSequence = 0;
  private sessionLoadQueue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: ChatSessionControllerDeps) {}

  /** 串行化会话加载，避免多个异步 loadSession 按完成顺序而非点击顺序改写当前会话。 */
  private loadSessionInOrder(sessionId: string): Promise<ChatMessage[] | null> {
    const pending = this.sessionLoadQueue.then(() => this.deps.getHistory().loadSession(sessionId));
    this.sessionLoadQueue = pending.then(() => undefined, () => undefined);
    return pending;
  }

  private viewMode: 'list' | 'conversation' = 'list';
  private browserNavigationBound = false;

  /**
   * 将会话列表作为当前 chat 页面自己的历史入口。
   * 会话详情只 push 同 URL 的 history state，因此浏览器返回先回列表，
   * 再返回才会离开 chat 页面回到 assistant/index。
   */
  bindBrowserNavigation(): void {
    if (this.browserNavigationBound) return;
    this.browserNavigationBound = true;
    const current = window.history.state;
    const base = current && typeof current === 'object' ? current as Record<string, unknown> : {};
    window.history.replaceState({
      ...base,
      __weiqiAssistantChat: { view: 'list' },
    }, '', window.location.href);

    window.addEventListener('popstate', (event: PopStateEvent) => {
      const state = event.state as { __weiqiAssistantChat?: { view?: string; sessionId?: string } } | null;
      const view = state?.__weiqiAssistantChat;
      if (view?.view === 'list') {
        void this.returnToList();
      } else if (view?.view === 'conversation' && view.sessionId) {
        void this.restoreSessionFromNavigation(view.sessionId);
      }
    });
  }

  private pushConversationHistory(sessionId: string): void {
    const current = window.history.state;
    const base = current && typeof current === 'object' ? current as Record<string, unknown> : {};
    window.history.pushState({
      ...base,
      __weiqiAssistantChat: { view: 'conversation', sessionId },
    }, '', window.location.href);
  }

  /** 浏览器前进恢复详情状态；不再 push 新历史项。 */
  private async restoreSessionFromNavigation(sessionId: string): Promise<void> {
    this.deps.abortCurrentResponse();
    const selection = ++this.sessionSelectionSequence;
    const messages = await this.loadSessionInOrder(sessionId);
    if (selection !== this.sessionSelectionSequence || !messages) return;
    this.deps.getKvKit()?.service.setSessionScope(sessionId);
    localStorage.setItem(LAST_SESSION_KEY, sessionId);
    const role = await this.deps.roles.readSessionRole(sessionId);
    if (selection !== this.sessionSelectionSequence) return;
    this.deps.roles.setCurrentRole(role);
    this.showConversationView();
    await this.renderSession(messages, sessionId);
    if (selection !== this.sessionSelectionSequence) return;
    this.deps.roles.syncRoleUI();
    this.deps.syncReadyState();
  }

  async restoreLastSession(): Promise<void> {
    // 每次进入 Assistant 都先显示会话列表；历史会话必须由用户主动选择。
    const rememberedRole = parseRoleId(localStorage.getItem(ROLE_STORAGE_KEY)) ?? DEFAULT_ROLE_ID;
    this.deps.roles.setCurrentRole(rememberedRole);
    await this.renderSessionList();
  }

  isListView(): boolean {
    return this.viewMode === 'list';
  }

  private showConversationView(): void {
    this.viewMode = 'conversation';
    const home = document.getElementById('sessionHome');
    const chat = document.getElementById('chatContainer');
    if (home) home.style.display = 'none';
    if (chat) chat.style.display = 'block';
    for (const id of ['miExport', 'miClear']) {
      const item = document.getElementById(id);
      if (item) item.style.display = '';
    }
  }

  async returnToList(): Promise<void> {
    // 当前执行完全依赖前端页面；离开会话即取消本轮，不保留后台执行。
    this.deps.abortCurrentResponse();
    ++this.sessionSelectionSequence;
    ++this.renderSessionSequence;
    // 保留旧会话的内存指针，直到新会话真正创建；已 abort 的请求仍携带原 sessionId，
    // 避免清空指针后异步收尾把消息误创建成一个孤立会话。
    this.deps.getKvKit()?.service.setSessionScope(null);
    this.deps.clearPendingFiles();
    this.deps.attachments.renderAttachPreview();
    this.deps.syncReadyState();
    await this.renderSessionList();
  }

  async renderSessionList(): Promise<void> {
    this.viewMode = 'list';
    const selection = ++this.sessionSelectionSequence;
    const sessions = (await this.deps.getHistory().getAllSessions())
      .sort((a, b) => b.data.updatedAt - a.data.updatedAt);
    if (selection !== this.sessionSelectionSequence) return;
    const home = document.getElementById('sessionHome');
    const chat = document.getElementById('chatContainer');
    if (!home || !chat) return;
    const cards = sessions.length === 0
      ? '<div class="session-empty">还没有会话，输入内容开始新的对话</div>'
      : sessions.map((s) => {
        const time = this.deps.formatTime(s.data.updatedAt);
        const summary = this.deps.escapeHtml(this.sessionTitleFromSession(s));
        const stored = parseRoleId(s.data.role);
        const role = getRole(stored ?? DEFAULT_ROLE_ID);
        const roleLabel = stored ? `${role.icon} ${role.label}` : `${role.icon} ${role.label}（旧）`;
        const roleBadge = `<span class="session-card__role">${this.deps.escapeHtml(roleLabel)}</span>`;
        return `<div class="session-card" data-session-id="${this.deps.escapeHtml(s.sessionId)}">
          <div class="session-card__body">
            <div class="session-card__time">${time}${roleBadge}</div>
            <div class="session-card__summary">${summary}</div>
          </div>
          <button type="button" class="session-card__delete" title="删除会话" aria-label="删除会话">🗑</button>
        </div>`;
      }).join('');
    home.innerHTML = `<div class="session-home-head">最近会话</div><div class="session-list">${cards}</div>`;
    chat.style.display = 'none';
    home.style.display = 'block';
    for (const id of ['miExport', 'miClear']) {
      const item = document.getElementById(id);
      if (item) item.style.display = 'none';
    }
    const title = document.getElementById('chatTitle');
    if (title) title.textContent = 'AI 对话';
    localStorage.removeItem(LAST_SESSION_KEY);
    this.bindSessionCards();
    this.deps.roles.syncRoleUI();
    this.deps.syncReadyState();
  }

  /** 旧版计划操作区已移除；任务创建后立即执行。 */
  async renderTaskPlanActions(): Promise<void> {
    document.getElementById('chatContainer')?.querySelectorAll('.task-plan-actions').forEach((node) => node.remove());
  }

  async renderSession(
    _messages: ChatMessage[],
    sessionId = this.deps.getHistory().getCurrentSession()?.sessionId,
  ): Promise<void> {
    const sequence = ++this.renderSessionSequence;
    // 显式按目标会话解析附件；不能依赖异步执行期间可能变化的「当前会话」。
    const resolved = await this.deps.getHistory().resolveAttachmentsForModel(undefined, sessionId);
    if (sequence !== this.renderSessionSequence
      || (sessionId && this.deps.getHistory().getCurrentSession()?.sessionId !== sessionId)) return;

    this.deps.renderer.clearMessages();
    const sorted = [...resolved].sort((a, b) => a.timestamp - b.timestamp);
    const container = document.getElementById('chatContainer');
    for (let index = 0; index < sorted.length; index++) {
      const msg = sorted[index]!;
      // 历史恢复不用打字机，避免刷新后逐字动画
      if (msg.displayMarkdown) {
        await this.deps.renderer.renderMessage(
          msg.content, msg.role === 'user', null, null,
          msg.actionUrl, msg.actionText, false, undefined, msg.timestamp,
          undefined, msg.displayMarkdown, undefined, true, msg.messageId, msg.contextLinked,
        );
      } else {
        await this.deps.renderer.renderMessage(
          msg.content, msg.role === 'user', null, null,
          msg.actionUrl, msg.actionText, false, undefined, msg.timestamp,
          undefined, undefined, undefined, true, msg.messageId,
        );
      }
      if (sequence !== this.renderSessionSequence
        || (sessionId && this.deps.getHistory().getCurrentSession()?.sessionId !== sessionId)) return;
      if (msg.attachments?.length) {
        const bubble = container?.querySelectorAll<HTMLElement>('.message').item(index);
        if (bubble) this.deps.attachments.renderMessageAttachments(bubble, msg.attachments);
      }
    }
    void this.updateTitle();
    await this.renderTaskPlanActions();
    if (sequence !== this.renderSessionSequence
      || (sessionId && this.deps.getHistory().getCurrentSession()?.sessionId !== sessionId)) return;
    this.scrollToBottom();
  }

  /** 本轮结束后回填用户消息附件；异步解析前后都校验会话归属。 */
  async renderLatestUserAttachments(startIndex: number, sessionId = this.deps.getHistory().getCurrentSession()?.sessionId): Promise<void> {
    const history = this.deps.getHistory();
    if (sessionId && history.getCurrentSession()?.sessionId !== sessionId) return;
    const getSessionMessages = (history as ChatHistoryManager & {
      getSessionMessages?: (id?: string) => Promise<ChatMessage[]>;
    }).getSessionMessages;
    const messages = typeof getSessionMessages === 'function'
      ? await getSessionMessages.call(history, sessionId)
      : history.getMessages();
    if (sessionId && history.getCurrentSession()?.sessionId !== sessionId) return;
    let index = -1;
    for (let i = messages.length - 1; i >= startIndex; i--) {
      if (messages[i]?.role === 'user' && messages[i]?.attachments?.length) { index = i; break; }
    }
    if (index < 0) return;
    // 按目标会话解析，不能依赖异步期间可能变化的当前会话。
    const resolved = (await history.resolveAttachmentsForModel(undefined, sessionId))[index];
    if (sessionId && history.getCurrentSession()?.sessionId !== sessionId) return;
    if (!resolved?.attachments?.length) return;
    const userOrdinal = messages.slice(0, index + 1).filter((message) => message.role === 'user').length - 1;
    const userBubbles = document.getElementById('chatContainer')?.querySelectorAll<HTMLElement>('.message.user');
    const targetBubble = userBubbles?.item(userOrdinal);
    if (targetBubble) this.deps.attachments.renderMessageAttachments(targetBubble, resolved.attachments);
  }


  async newSession(clearUI = true): Promise<void> {
    this.deps.abortCurrentResponse();
    const selection = ++this.sessionSelectionSequence;
    const id = await this.deps.getHistory().createSession('新对话');
    if (selection !== this.sessionSelectionSequence) return;
    this.deps.getKvKit()?.service.setSessionScope(id);
    localStorage.setItem(LAST_SESSION_KEY, id);
    // 角色固化进会话数据：新建的会话沿用当前角色
    await this.deps.roles.writeSessionRole(this.deps.roles.getCurrentRole());
    if (selection !== this.sessionSelectionSequence) return;
    this.pushConversationHistory(id);
    this.showConversationView();
    if (clearUI) {
      this.deps.renderer.clearMessages();
      void this.updateTitle();
    }
    // 新会话不该把上一个会话里没发的附件带过去
    this.deps.clearPendingFiles();
    this.deps.attachments.renderAttachPreview();
    this.deps.toggleMenu(false);
    this.deps.roles.syncRoleUI();
    this.deps.syncReadyState();
  }

  /**
   * 标题栏显示会话数据里的 title（模型精炼后的短标题写在这里）。
   * 此前这里从消息里重算，导致 ChatUseCase 写进存储的 title 根本没被读到。
   * 统一再过一次 clampTitle，保证任何来源的标题都不超展示上限。
   */
  async updateTitle(): Promise<void> {
    const el = document.getElementById('chatTitle');
    if (!el) return;
    const sessionId = this.deps.getHistory().getCurrentSession()?.sessionId;
    const stored = await this.deps.getHistory().getCurrentSessionWithTitle();
    if (this.deps.getHistory().getCurrentSession()?.sessionId !== sessionId) return;
    const title = stored ? clampTitle(stored.title) : '新对话';
    el.textContent = title;
    el.setAttribute('title', title); // 桌面端悬停可看全（精炼后本就很短）
  }

  /** 兜底标题：第一条 user 消息压平后截断到展示上限（不碰附件/base64） */
  sessionTitle(meta: { sessionId: string; messages: ChatMessage[] }): string {
    const first = meta.messages.find((m) => m.role === 'user');
    return first ? clampTitle(first.content) : '新对话';
  }

  scrollToBottom(): void {
    const container = document.getElementById('chatContainer');
    if (container) container.scrollTop = container.scrollHeight;
  }

  // ---------- 历史会话弹框：卡片式，显示时间 + 摘要 ----------

  async showHistory(): Promise<void> {
    await this.renderSessionList();
  }

  bindSessionCards(): void {
    document.querySelectorAll<HTMLElement>('.session-card').forEach((card) => {
      card.addEventListener('click', async (event) => {
        // 删除按钮在卡片内，冒泡上来的点击不能顺手把会话又打开一遍
        if ((event.target as HTMLElement).closest('.session-card__delete')) return;
        this.deps.dialog.close();
        const id = card.getAttribute('data-session-id');
        if (!id) return;
        this.deps.abortCurrentResponse();
        const selection = ++this.sessionSelectionSequence;
        const messages = await this.loadSessionInOrder(id);
        if (selection !== this.sessionSelectionSequence || !messages) return;
        localStorage.setItem(LAST_SESSION_KEY, id);
        this.deps.getKvKit()?.service.setSessionScope(id);
        const role = await this.deps.roles.readSessionRole(id);
        if (selection !== this.sessionSelectionSequence) return;
        this.deps.roles.setCurrentRole(role);
        this.pushConversationHistory(id);
        this.showConversationView();
        await this.renderSession(messages, id);
        if (selection !== this.sessionSelectionSequence) return;
        this.deps.roles.syncRoleUI();
        this.deps.syncReadyState();
      });
      const deleteBtn = card.querySelector<HTMLButtonElement>('.session-card__delete');
      deleteBtn?.addEventListener('click', (event) => {
        event.stopPropagation();
        void this.confirmDeleteSession(card);
      });
    });
  }

  /**
   * 删除会话走卡片内联二次确认：WebDialog 是单例，不能嵌套弹确认框；
   * window.confirm 在 WebView 里行为不可控，与插件面板的删除保持一致。
   * 卡片上的会话标题只用于确认文案，textContent 写入防注入。
   */
  async confirmDeleteSession(card: HTMLElement): Promise<void> {
    const id = card.getAttribute('data-session-id');
    if (!id || card.querySelector('.session-card__confirm')) return;

    const summary = card.querySelector('.session-card__summary')?.textContent ?? '';
    const bar = document.createElement('div');
    bar.className = 'session-card__confirm';
    // 整个确认栏的点击都不得冒泡到卡片（卡片 click = 打开该会话）
    bar.addEventListener('click', (e) => e.stopPropagation());
    const tip = document.createElement('span');
    tip.textContent = summary ? `确认删除「${summary}」？` : '确认删除该会话？';
    const yes = document.createElement('button');
    yes.type = 'button';
    yes.className = 'session-card__confirm-yes';
    yes.textContent = '确认删除';
    const no = document.createElement('button');
    no.type = 'button';
    no.textContent = '取消';
    no.addEventListener('click', () => bar.remove());
    yes.addEventListener('click', () => void (async () => {
      // deleteSession 会清空当前会话指针，是否删掉当前会话必须在调用前判定
      const wasCurrent = this.deps.getHistory().getCurrentSession()?.sessionId === id;
      try {
        await this.deps.getHistory().deleteSession(id);
        bar.remove();
        await this.afterSessionDeleted(id, wasCurrent);
      } catch (error) {
        tip.textContent = `删除失败：${error instanceof Error ? error.message : String(error)}`;
      }
    })());
    bar.append(tip, yes, no);
    card.append(bar);
  }

  /**
   * 删除后的页面收尾：列表即时刷新（不重开 dialog）。
   * 若删除当前会话，将当前浏览器历史状态改为列表，避免前进键重新打开已删除的会话。
   */
  async afterSessionDeleted(sessionId: string, wasCurrent: boolean): Promise<void> {
    const selection = wasCurrent ? ++this.sessionSelectionSequence : this.sessionSelectionSequence;
    await this.deps.getMemoryBindings()?.clearSession(sessionId);
    await this.deps.getHistory().clearSessionTaskBindings(sessionId);
    if (wasCurrent && selection !== this.sessionSelectionSequence) return;

    const card = Array.from(document.querySelectorAll<HTMLElement>('.session-card'))
      .find((item) => item.getAttribute('data-session-id') === sessionId);
    card?.remove();
    const list = document.querySelector('.session-home .session-list');
    if (list && !list.querySelector('.session-card')) {
      const empty = document.createElement('div');
      empty.className = 'session-empty';
      empty.textContent = '还没有会话，输入内容开始新的对话';
      list.append(empty);
    }

    if (!wasCurrent) return;
    this.deps.getKvKit()?.service.setSessionScope(null);
    if (sessionId === localStorage.getItem(LAST_SESSION_KEY)) {
      localStorage.removeItem(LAST_SESSION_KEY);
    }
    const currentState = window.history.state;
    const base = currentState && typeof currentState === 'object'
      ? currentState as Record<string, unknown>
      : {};
    window.history.replaceState({
      ...base,
      __weiqiAssistantChat: { view: 'list' },
    }, '', window.location.href);
    // 删除当前会话后仍停留在列表，不自动跳进另一个历史会话，也不创建空会话。
    await this.renderSessionList();
  }

  sessionTitleFromSession(s: ChatSession): string {
    const stored = s.data.title?.trim();
    return stored
      ? clampTitle(stored)
      : this.sessionTitle({ sessionId: s.sessionId, messages: s.data.messages ?? [] });
  }

  // ---------- 导出 / 清空（仅当前会话） ----------

  async exportCurrent(): Promise<void> {
    this.deps.toggleMenu(false);
    const meta = this.deps.getHistory().getCurrentSession();
    if (!meta || meta.messages.length === 0) {
      await this.deps.renderer.renderMessage('当前会话暂无消息可导出。', false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false);
      return;
    }
    const stored = await this.deps.getHistory().getCurrentSessionWithTitle();
    // 导出是独立快照：将附件引用还原为本体，确保 JSON 文件可离线携带。
    const exportMessages = await this.deps.getHistory().resolveAttachmentsForModel();
    const filename = `weiqi-chat-${new Date().toISOString().slice(0, 10)}.json`;
    const result = await this.deps.exporter.exportJSON(
      {
        sessionId: meta.sessionId,
        title: clampTitle(stored?.title ?? this.sessionTitle(meta)),
        // 角色是会话固有属性，导出一并带上，避免回灌后角色丢失
        role: this.deps.roles.getCurrentRole(),
        messages: exportMessages,
      },
      filename,
    );
    const hasAttachments = meta.messages.some((m) => m.attachments?.length);
    const note = result.success && hasAttachments
      ? '（包含 PDF/图片附件本体，文件可能较大，请自行保管）'
      : '';
    await this.deps.renderer.renderMessage(
      (result.success ? `已导出当前会话（${meta.messages.length} 条消息）` : `导出失败：${result.error ?? '未知错误'}`) + note,
      false, null, null, undefined, undefined, false,
      undefined, undefined, undefined, undefined, undefined, false,
    );
  }

  async clearCurrent(): Promise<void> {
    this.deps.toggleMenu(false);
    await this.deps.getHistory().clearCurrentSession();
    this.deps.renderer.clearMessages();
    void this.updateTitle();
    this.deps.clearPendingFiles();
    this.deps.attachments.renderAttachPreview();
    // 清空后没有聊天记录了，角色解锁（按钮由 🔒 变回 ▾）
    this.deps.roles.syncRoleUI();
    this.deps.syncReadyState();
    await this.deps.renderer.renderMessage('当前会话已清空。', false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false);
  }
}
