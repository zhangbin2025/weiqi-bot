import type { ChatUseCase } from '../../../../../../application/chat/ChatUseCase';
import type { ChatRoleId } from '../../../../../../application/chat/ChatRole';
import type { TokenUsagePanel } from '../TokenUsagePanel';
import type { ChatAttachmentController } from './ChatAttachmentController';
import type { ChatMemoryController } from './ChatMemoryController';
import type { ChatPluginController } from './ChatPluginController';
import type { ChatPromptController } from './ChatPromptController';
import type { ChatRoleController } from './ChatRoleController';
import type { ChatSessionController } from './ChatSessionController';
import type { ChatSkillController } from './ChatSkillController';
import type { ChatTaskController } from './ChatTaskController';

export interface ChatPageUiControllerDeps {
  attachments: ChatAttachmentController;
  memory: ChatMemoryController;
  tasks: ChatTaskController;
  sessions: ChatSessionController;
  plugins: ChatPluginController;
  promptController: ChatPromptController;
  skills: ChatSkillController;
  tokenPanel: TokenUsagePanel;
  roles: ChatRoleController;
  getUseCase(): ChatUseCase;
  getCurrentRole(): ChatRoleId;
  getActiveResponseController(): AbortController | null;
  handleSend(): Promise<void>;
}

/** 对话页 DOM 事件绑定、菜单和输入就绪状态；不负责业务数据装配。 */
export class ChatPageUiController {
  constructor(private readonly deps: ChatPageUiControllerDeps) {}

  bindUI(): void {
    this.deps.attachments.bindAttachUI();
    document.getElementById('memoryBtn')?.addEventListener('click', () => {
      this.closeAddMessageMenu();
      void this.deps.memory.showMemoryPanel();
    });
    document.getElementById('taskBtn')?.addEventListener('click', () => {
      this.closeAddMessageMenu();
      void this.deps.tasks.showTaskPanel();
    });
    const addMessageBtn = document.getElementById('addMessageBtn');
    addMessageBtn?.addEventListener('click', (event) => {
      event.stopPropagation();
      if (this.deps.getActiveResponseController()) {
        this.deps.getActiveResponseController()?.abort();
        return;
      }
      const input = document.getElementById('userInput') as HTMLTextAreaElement | null;
      if (input && input.value.trim()) {
        void this.deps.handleSend();
        return;
      }
      this.toggleAddMessageMenu();
    });
    document.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      if (target && !target.closest('#addMessageMenu') && !target.closest('#addMessageBtn')) {
        this.closeAddMessageMenu();
      }
    });
    const input = document.getElementById('userInput') as HTMLTextAreaElement | null;
    input?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        void this.deps.handleSend();
      }
    });
    input?.addEventListener('input', () => this.deps.attachments.handleInput(input));
    input?.addEventListener('paste', (event) => this.deps.attachments.handlePaste(event as ClipboardEvent, input));
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        const active = this.deps.getActiveResponseController();
        if (active) {
          event.preventDefault();
          active.abort();
        }
      }
    });

    document.getElementById('menuBtn')?.addEventListener('click', () => this.toggleMenu());
    document.getElementById('menuOverlay')?.addEventListener('click', () => this.toggleMenu(false));
    document.getElementById('miNew')?.addEventListener('click', () => void this.deps.sessions.newSession());
    document.getElementById('miHistory')?.addEventListener('click', () => void this.deps.sessions.showHistory());
    document.getElementById('miExport')?.addEventListener('click', () => void this.deps.sessions.exportCurrent());
    document.getElementById('miClear')?.addEventListener('click', () => void this.deps.sessions.clearCurrent());
    document.getElementById('miPlugin')?.addEventListener('click', () => void this.deps.plugins.showPanel());
    document.getElementById('miPrompts')?.addEventListener('click', () => void this.deps.promptController.showPromptPanel());
    document.getElementById('miSkill')?.addEventListener('click', () => void this.deps.skills.showPanel());
    document.getElementById('miToken')?.addEventListener('click', () => {
      this.toggleMenu(false);
      void this.deps.tokenPanel.open();
    });

    document.getElementById('roleBtn')?.addEventListener('click', (event) => {
      event.stopPropagation();
      this.deps.roles.toggleRoleMenu();
    });
    document.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      if (target && !target.closest('#roleBtn') && !target.closest('#roleMenu')) {
        this.deps.roles.toggleRoleMenu(false);
      }
    });
  }

  toggleMenu(force?: boolean): void {
    const menu = document.getElementById('commandMenu');
    const overlay = document.getElementById('menuOverlay');
    if (!menu || !overlay) return;
    const show = force ?? (menu.style.display !== 'block');
    menu.style.display = show ? 'block' : 'none';
    overlay.style.display = show ? 'block' : 'none';
  }

  syncAddMessageBtnIcon(responding: boolean): void {
    const button = document.getElementById('addMessageBtn') as HTMLButtonElement | null;
    if (!button) return;
    const input = document.getElementById('userInput') as HTMLTextAreaElement | null;
    const hasText = Boolean(input && input.value.trim());
    if (responding) {
      button.textContent = '■';
      button.title = '停止响应';
      button.setAttribute('aria-label', '停止响应');
      button.setAttribute('aria-expanded', 'false');
      button.classList.toggle('add-message-btn--stop', true);
      button.classList.toggle('add-message-btn--send', false);
      this.closeAddMessageMenu();
    } else if (hasText) {
      button.textContent = '➤';
      button.title = '发送';
      button.setAttribute('aria-label', '发送');
      button.setAttribute('aria-expanded', 'false');
      button.classList.toggle('add-message-btn--stop', false);
      button.classList.toggle('add-message-btn--send', true);
      this.closeAddMessageMenu();
    } else {
      button.textContent = '+';
      button.title = '附加消息';
      button.setAttribute('aria-label', '附加消息');
      button.setAttribute('aria-expanded', 'false');
      button.classList.toggle('add-message-btn--stop', false);
      button.classList.toggle('add-message-btn--send', false);
    }
  }

  syncReadyState(): void {
    const ready = this.deps.getUseCase().isReady();
    const input = document.getElementById('userInput') as HTMLTextAreaElement | null;
    const banner = document.getElementById('notReady');
    const responding = Boolean(this.deps.getActiveResponseController());
    if (input) {
      input.disabled = !ready || responding;
      input.placeholder = ready ? this.rolePlaceholder() : '请先到功能助手配置 LLM';
    }
    this.syncAddMessageBtnIcon(responding);
    if (banner) banner.style.display = ready ? 'none' : 'block';
  }

  private rolePlaceholder(): string {
    const role = this.deps.getCurrentRole();
    if (role === 'dev') return '描述技能或插件需求，或直接说触发词验收…';
    if (role === 'remote') return '描述需要远程处理的事项…';
    return '继续对话…';
  }

  private toggleAddMessageMenu(force?: boolean): void {
    const menu = document.getElementById('addMessageMenu');
    const button = document.getElementById('addMessageBtn');
    if (!menu || !button) return;
    const open = force ?? !menu.classList.contains('is-open');
    menu.classList.toggle('is-open', open);
    button.setAttribute('aria-expanded', String(open));
  }

  private closeAddMessageMenu(): void {
    this.toggleAddMessageMenu(false);
  }
}
