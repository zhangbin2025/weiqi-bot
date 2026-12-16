/**
 * 会话角色状态、切换规则与角色菜单 UI。
 */
import type { ChatHistoryManager } from '../../../../../../application/assistant/ChatHistoryManager';
import type { AssistantRenderer } from '../AssistantRenderer';
import { CHAT_ROLES, DEFAULT_ROLE_ID, ROLE_STORAGE_KEY, getRole, parseRoleId, type ChatRoleId } from '../../../../../../application/chat/ChatRole';

export interface ChatRoleControllerDeps {
  getHistory: () => ChatHistoryManager;
  renderer: AssistantRenderer;
  getCurrentRole: () => ChatRoleId;
  setCurrentRole: (role: ChatRoleId) => void;
  remoteAvailable: () => boolean;
  /** 仅检测远程配置，不等待 MCP 握手。 */
  remoteConfigured?: () => boolean;
  toggleMenu: (force?: boolean) => void;
  syncReadyState: () => void;
  /** 列表页选择角色只设置新会话默认值，不修改上一次打开的历史会话。 */
  isSessionListView?: () => boolean;
}

export class ChatRoleController {
  constructor(private readonly deps: ChatRoleControllerDeps) {}

  private remoteConfigured(): boolean {
    return this.deps.remoteConfigured?.() ?? this.deps.remoteAvailable();
  }

  getCurrentRole(): ChatRoleId {
    return this.deps.getCurrentRole();
  }

  setCurrentRole(role: ChatRoleId): void {
    this.deps.setCurrentRole(role);
  }

  async readSessionRole(sessionId: string): Promise<ChatRoleId> {
    const sessions = await this.deps.getHistory().getAllSessions();
    const data = sessions.find((s) => s.sessionId === sessionId)?.data;
    return parseRoleId(data?.role) ?? DEFAULT_ROLE_ID;
  }

  /** 把角色固化进当前会话数据（一旦写入，后续保存都会保留） */
  async writeSessionRole(role: ChatRoleId): Promise<void> {
    await this.deps.getHistory().setCurrentSessionRole(role);
    localStorage.setItem(ROLE_STORAGE_KEY, role); // 只用于「全新用户默认角色」
  }

  /** 当前会话是否已有聊天记录（有则角色锁定，不允许切换） */
  currentSessionHasMessages(): boolean {
    if (this.deps.isSessionListView?.()) return false;
    return (this.deps.getHistory().getCurrentSession()?.messages.length ?? 0) > 0;
  }

  /**
   * 已有聊天记录的会话不能切换角色 ——
   * 角色决定 system prompt 与背景知识，中途换角色会让同一段历史被
   * 两套不同的知识体系解释。用户须先返回列表，再选择新角色并开始新会话。
   */
  async switchRole(roleId: ChatRoleId): Promise<void> {
    const role = getRole(roleId);
    this.toggleRoleMenu(false);

    if (role.id === this.deps.getCurrentRole()) return; // 点当前角色，什么都不做

    if (this.currentSessionHasMessages()) {
      await this.deps.renderer.renderMessage(
        `当前会话已有聊天记录，角色已固定为「${getRole(this.deps.getCurrentRole()).label}」，不能切换。`
        + '请返回会话列表，开始新会话后再选择角色。',
        false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false,
      );
      return;
    }

    // 列表页尚无当前会话：只更新新会话默认角色，不创建空会话，也不向隐藏的聊天区写消息。
    // 已打开的空会话则直接更新该会话角色，保持原有行为。
    const isListView = this.deps.isSessionListView?.() ?? false;
    const hasCurrentSession = !isListView && Boolean(this.deps.getHistory().getCurrentSession());
    this.deps.setCurrentRole(role.id);
    if (isListView) localStorage.setItem(ROLE_STORAGE_KEY, role.id);
    else await this.writeSessionRole(role.id);
    if (hasCurrentSession) {
      await this.deps.renderer.renderMessage(
        `已切换到「${role.label}」角色：${role.description}。`,
        false, null, null, undefined, undefined, false,
        undefined, undefined, undefined, undefined, undefined, false,
      );
    }
    this.syncRoleUI();
    this.deps.syncReadyState();
  }

  /** 角色是否被当前会话锁定（供 UI 显示「已固定」提示） */
  isRoleLocked(): boolean {
    return this.currentSessionHasMessages();
  }

  /** 仅远程能力可用时显示角色切换；普通开发模式不需要角色选择。 */
  syncRoleUI(): void {
    const role = getRole(this.deps.getCurrentRole());
    const picker = document.querySelector<HTMLElement>('.role-picker');
    if (picker) picker.style.display = this.remoteConfigured() ? '' : 'none';
    const locked = this.isRoleLocked();
    const btn = document.getElementById('roleBtn');
    if (btn) {
      // 动态文本一律 textContent，绝不拼进 innerHTML
      btn.textContent = locked
        ? `${role.icon} ${role.label} 🔒`
        : `${role.icon} ${role.label} ▾`;
      btn.setAttribute('aria-label', locked
        ? `当前角色：${role.label}，本会话已固定`
        : `当前角色：${role.label}，点击切换`);
      btn.classList.toggle('role-btn--locked', locked);
    }
    const input = document.getElementById('userInput') as HTMLTextAreaElement | null;
    if (input && !input.disabled) input.placeholder = role.placeholder;

    const menu = document.getElementById('roleMenu');
    if (menu) {
      menu.textContent = '';
      if (locked) {
        const hint = document.createElement('div');
        hint.className = 'role-menu__hint';
        hint.textContent = '本会话已有聊天记录，角色已固定。新建会话后可重新选择。';
        menu.append(hint);
      }
      for (const item of CHAT_ROLES.filter((candidate) => candidate.id !== 'chat' && (candidate.id !== 'remote' || this.remoteConfigured()))) {
        const row = document.createElement('button');
        row.type = 'button';
        const isCurrent = item.id === this.deps.getCurrentRole();
        const disabled = locked && !isCurrent;
        row.className = 'role-option'
          + (isCurrent ? ' is-active' : '')
          + (disabled ? ' is-disabled' : '');
        row.disabled = disabled;
        const title = document.createElement('span');
        title.className = 'role-option__title';
        title.textContent = `${item.icon} ${item.label}`;
        const desc = document.createElement('span');
        desc.className = 'role-option__desc';
        desc.textContent = disabled ? '当前会话已锁定，新建会话后可切换' : item.id === 'remote' && !this.deps.remoteAvailable() ? '当前远程服务不可用，发送时由远程工具装配降级处理' : item.description;
        row.append(title, desc);
        if (!disabled) row.addEventListener('click', () => void this.switchRole(item.id));
        menu.append(row);
      }
    }
  }

  toggleRoleMenu(force?: boolean): void {
    const menu = document.getElementById('roleMenu');
    if (!menu) return;
    const show = force ?? (menu.style.display !== 'block');
    if (show && !this.remoteConfigured()) return;
    menu.style.display = show ? 'block' : 'none';
    // 切换角色菜单时顺手关掉右上角菜单，避免两层浮层叠着
    if (show) this.deps.toggleMenu(false);
  }

}
