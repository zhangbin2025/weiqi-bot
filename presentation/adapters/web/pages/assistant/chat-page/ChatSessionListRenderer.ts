import type { ChatHistoryManager } from '../../../../../../application/assistant/ChatHistoryManager';
import type { ChatSessionSummary } from '../../../../../../application/assistant/ChatSessionIndex';
import { clampTitle } from '../../../../../../application/chat/SessionTitle';
import { DEFAULT_ROLE_ID, getRole, parseRoleId } from '../../../../../../application/chat/ChatRole';

export interface ChatSessionListRendererDeps {
  getHistory: () => ChatHistoryManager;
  formatTime: (timestamp: number) => string;
  escapeHtml: (value: string) => string;
}

/** 会话列表只读轻量索引，并按页追加卡片。 */
export class ChatSessionListRenderer {
  private readonly pageSize = 30;
  private offset = 0;
  private sequence = 0;
  private loading = false;

  constructor(private readonly deps: ChatSessionListRendererDeps) {}

  reset(): number {
    this.offset = 0;
    this.loading = false;
    return ++this.sequence;
  }

  invalidate(): void {
    this.loading = false;
    ++this.sequence;
  }

  async loadNext(): Promise<void> {
    await this.loadPage(this.sequence);
  }

  private renderCard(session: ChatSessionSummary): string {
    const time = this.deps.formatTime(session.updatedAt);
    const summary = this.deps.escapeHtml(clampTitle(session.title || '新对话'));
    const stored = parseRoleId(session.role);
    const role = getRole(stored ?? DEFAULT_ROLE_ID);
    const roleLabel = stored ? `${role.icon} ${role.label}` : `${role.icon} ${role.label}（旧）`;
    const roleBadge = `<span class="session-card__role">${this.deps.escapeHtml(roleLabel)}</span>`;
    return `<div class="session-card" data-session-id="${this.deps.escapeHtml(session.sessionId)}">
      <div class="session-card__body">
        <div class="session-card__time">${time}${roleBadge}</div>
        <div class="session-card__summary">${summary}</div>
      </div>
      <button type="button" class="session-card__delete" title="删除会话" aria-label="删除会话">🗑</button>
    </div>`;
  }

  private async loadPage(sequence: number): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    const list = document.querySelector<HTMLElement>('#sessionHome .session-list, .session-home .session-list');
    const moreWrap = document.querySelector<HTMLElement>('#sessionHome .session-list-more-wrap, .session-home .session-list-more-wrap');
    const moreButton = moreWrap?.querySelector<HTMLButtonElement>('.session-list-more');
    if (!list) {
      this.loading = false;
      return;
    }
    if (moreButton) {
      moreButton.disabled = true;
      moreButton.textContent = '加载中…';
    }
    try {
      const history = this.deps.getHistory();
      const sessions = typeof history.getSessionSummaries === 'function'
        ? await history.getSessionSummaries(this.offset, this.pageSize)
        : (await history.getAllSessions())
          .sort((a, b) => b.data.updatedAt - a.data.updatedAt)
          .slice(this.offset, this.offset + this.pageSize)
          .map((session) => ({
            id: session.sessionId,
            sessionId: session.sessionId,
            title: session.data.title || '新对话',
            updatedAt: session.data.updatedAt,
            ...(session.data.role ? { role: session.data.role } : {}),
          }));
      if (sequence !== this.sequence) return;
      if (this.offset === 0) list.innerHTML = '';
      if (sessions.length === 0 && this.offset === 0) {
        list.innerHTML = '<div class="session-empty">还没有会话，输入内容开始新的对话</div>';
      } else {
        list.insertAdjacentHTML('beforeend', sessions.map((session) => this.renderCard(session)).join(''));
      }
      this.offset += sessions.length;
      if (moreWrap) moreWrap.style.display = sessions.length === this.pageSize ? '' : 'none';
    } catch (error) {
      if (sequence === this.sequence) {
        list.innerHTML = `<div class="session-empty">加载会话失败：${this.deps.escapeHtml(error instanceof Error ? error.message : String(error))}</div>`;
      }
    } finally {
      if (sequence === this.sequence) this.loading = false;
      if (moreButton && sequence === this.sequence) {
        moreButton.disabled = false;
        moreButton.textContent = '加载更多';
      }
    }
  }
}
