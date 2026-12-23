import type { ChatUseCase } from '../../../../../../application/chat/ChatUseCase';
import { getRole, type ChatRoleId } from '../../../../../../application/chat/ChatRole';
import type { TokenUsagePanel } from '../TokenUsagePanel';
import type { ChatAttachmentController } from './ChatAttachmentController';
import type { ChatMemoryController } from './ChatMemoryController';
import type { ChatPluginController } from './ChatPluginController';
import type { ChatMiniAppController } from './ChatMiniAppController';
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
  miniApps: ChatMiniAppController;
  promptController: ChatPromptController;
  skills: ChatSkillController;
  tokenPanel: TokenUsagePanel;
  roles: ChatRoleController;
  getUseCase(): ChatUseCase;
  getCurrentRole(): ChatRoleId;
  getActiveResponseController(): AbortController | null;
  handleSend(): Promise<void>;
}

/** 同一页面内即使重复绑定了多个控制器，发送也只能有一个在途。 */
const activeSendDocuments = new WeakSet<Document>();

/** 对话页 DOM 事件绑定、菜单和输入就绪状态；不负责业务数据装配。 */
export class ChatPageUiController {
  constructor(private readonly deps: ChatPageUiControllerDeps) {}
  private async handleInputSend(): Promise<void> {
    // 锁覆盖「创建会话 + 完整发送」；用 Document 共享锁，防止 Android
    // WebView 重复绑定事件或重复派发点击时，不同控制器各自创建一个会话。
    if (activeSendDocuments.has(document)) return;
    activeSendDocuments.add(document);
    try {
      // 列表页输入永远创建新会话，不会沿用上一次打开的历史上下文。
      if (this.deps.sessions.isListView()) {
        const sessionId = await this.deps.sessions.newSession();
        // 会话创建可能被返回列表/切换会话打断；取消后绝不能继续发送。
        if (!sessionId) return;
      }
      await this.deps.handleSend();
    } finally {
      activeSendDocuments.delete(document);
    }
  }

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
        void this.handleInputSend();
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
        void this.handleInputSend();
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
    document.getElementById('miExport')?.addEventListener('click', () => void this.deps.sessions.exportCurrent());
    document.getElementById('miClear')?.addEventListener('click', () => void this.deps.sessions.clearCurrent());
    document.getElementById('miPlugin')?.addEventListener('click', () => void this.deps.plugins.showPanel());
    document.getElementById('miMiniApp')?.addEventListener('click', () => void this.deps.miniApps.showPanel());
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
      input.placeholder = ready
        ? (this.deps.sessions.isListView() ? '输入内容，开始新的对话…' : this.rolePlaceholder())
        : '请先到功能助手配置 LLM';
    }
    this.syncAddMessageBtnIcon(responding);
    if (banner) banner.style.display = ready ? 'none' : 'block';
  }

  private rolePlaceholder(): string {
    return getRole(this.deps.getCurrentRole()).placeholder;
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
