import type { AssistantRenderer } from '../AssistantRenderer';
import type { ChatHistoryManager } from '../../../../../../application/assistant/ChatHistoryManager';
import type { ChatUseCase, LocalFileInput } from '../../../../../../application/chat/ChatUseCase';
import { ROLE_STORAGE_KEY, type ChatRoleId } from '../../../../../../application/chat/ChatRole';
import type { WebDialog } from '../../../components/Dialog';
import type { ChatAttachmentController } from './ChatAttachmentController';
import type { ChatSessionController } from './ChatSessionController';

export interface ChatConversationControllerDeps {
  renderer: AssistantRenderer;
  dialog: WebDialog;
  getHistory(): ChatHistoryManager;
  getUseCase(): ChatUseCase;
  getPendingFiles(): LocalFileInput[];
  clearPendingFiles(): void;
  getActiveResponseController(): AbortController | null;
  setActiveResponseController(controller: AbortController | null): void;
  setCurrentRole(role: ChatRoleId): void;
  syncReadyState(): void;
  hasPlugin(): boolean;
  refreshPluginPanel(): Promise<void>;
  attachments: Pick<ChatAttachmentController, 'autoResize' | 'renderAttachPreview'>;
  sessions: Pick<
    ChatSessionController,
    'newSession' | 'renderLatestUserAttachments' | 'renderTaskPlanActions' | 'updateTitle'
  >;
}

/** 消息发送与深链委托；页面状态通过窄接口读写，不持有 ChatPage。 */
export class ChatConversationController {
  constructor(private readonly deps: ChatConversationControllerDeps) {}

  async handleSend(): Promise<void> {
    const active = this.deps.getActiveResponseController();
    if (active) {
      active.abort();
      return;
    }
    const input = document.getElementById('userInput') as HTMLTextAreaElement | null;
    if (!input) return;
    if (input.disabled) {
      const banner = document.getElementById('notReady');
      if (banner) banner.style.display = 'block';
      return;
    }
    const text = input.value.trim();
    const files = this.deps.getPendingFiles();
    const modeEl = document.getElementById('pdfMode') as HTMLSelectElement | null;
    const pdfMode = modeEl?.value === 'images' ? 'images' : 'text';
    if (!text && files.length === 0) return;
    const selectPdfPages = async (pageCount: number, limit: number): Promise<string | null> => {
      const value = await this.deps.dialog.show({
        type: 'prompt',
        title: '选择 PDF 转换页码',
        content: `PDF 共 ${pageCount} 页，默认自动转换上限为 ${limit} 页。请输入要转换的页码范围（例如：1-20,25,30-${pageCount}）；取消则跳过该 PDF。`,
        inputPlaceholder: `1-${limit}`,
        inputDefaultValue: `1-${limit}`,
        confirmText: '转换',
        cancelText: '跳过',
      });
      return typeof value === 'string' ? value : null;
    };
    input.value = '';
    this.deps.attachments.autoResize(input);
    this.deps.clearPendingFiles();
    this.deps.attachments.renderAttachPreview();

    const history = this.deps.getHistory();
    const isFirstUserTurn = (history.getCurrentSession()?.messages ?? [])
      .filter((message) => message.role === 'user').length === 0;
    const titleSessionId = history.getCurrentSession()?.sessionId;
    const titleSourceText = text || '请阅读我附加的文件并说明其内容。';
    const historyStartIndex = history.getMessages().length;
    const responseController = new AbortController();
    this.deps.setActiveResponseController(responseController);
    this.deps.syncReadyState();
    try {
      await this.deps.getUseCase().send(titleSourceText, {
        ...(files.length > 0 ? { files } : {}),
        pdfMode,
        selectPdfPages,
        signal: responseController.signal,
        ...(titleSessionId ? { sessionId: titleSessionId } : {}),
        onPdfProgress: (filename, completed, total) => {
          const progress = document.getElementById('attachProgress');
          if (progress) {
            progress.style.display = 'block';
            progress.textContent = `正在转换 ${filename}：${completed}/${total} 页`;
          }
        },
      });
    } finally {
      if (this.deps.getActiveResponseController() === responseController) {
        this.deps.setActiveResponseController(null);
        this.deps.syncReadyState();
      }
      const progress = document.getElementById('attachProgress');
      if (progress) { progress.style.display = 'none'; progress.textContent = ''; }
    }
    // 切换会话会取消本轮；旧请求的 finally 不能再操作新会话 DOM 或面板。
    if (responseController.signal.aborted
      || (titleSessionId && history.getCurrentSession()?.sessionId !== titleSessionId)) return;
    await this.deps.sessions.renderLatestUserAttachments(historyStartIndex, titleSessionId);
    if (!titleSessionId || history.getCurrentSession()?.sessionId === titleSessionId) {
      await this.deps.sessions.renderTaskPlanActions();
    }
    if (isFirstUserTurn && titleSessionId && !responseController.signal.aborted) {
      void this.deps.sessions.updateTitle();
      void this.deps.getUseCase().refineSessionTitle(titleSourceText, titleSessionId)
        .then((refined) => { if (refined) void this.deps.sessions.updateTitle(); })
        .catch(() => { /* 标题精炼失败不影响对话 */ });
    }
    if (this.deps.hasPlugin() && document.getElementById('pluginPanelRoot')) {
      await this.deps.refreshPluginPanel();
    }
  }

  async handleUrlTaskNavigation(rawUrl: string): Promise<void> {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      await this.deps.renderer.renderMessage(
        '收到的链接格式无效，无法交给 LLM 读取。',
        false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false,
      );
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      await this.deps.renderer.renderMessage(
        '目前只支持读取 http / https 网页链接。',
        false, null, null, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false,
      );
      return;
    }

    const preferredRole = localStorage.getItem(ROLE_STORAGE_KEY);
    this.deps.setCurrentRole('chat');
    await this.deps.sessions.newSession();
    if (preferredRole === null) localStorage.removeItem(ROLE_STORAGE_KEY);
    else localStorage.setItem(ROLE_STORAGE_KEY, preferredRole);

    const input = document.getElementById('userInput') as HTMLTextAreaElement | null;
    if (!input) return;
    input.value = rawUrl;
    this.deps.attachments.autoResize(input);
    await this.handleSend();
  }
}
