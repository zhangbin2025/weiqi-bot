/**
 * 附件按钮可用性回归（2026-11-13 用户实测「点击附件按钮没有反应」）
 *
 * 三个必须锁住的点：
 * 1. bindEarlyUI() 在 resolveProxyUrl / IndexedDB / 插件初始化之前就能绑定；
 * 2. 重复调用幂等（onclick 赋值，不会叠加多个文件选择器）；
 * 3. 选附件是纯本地行为，不依赖 LLM 是否就绪。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ChatPage, detectPastedTableFormat, LARGE_INPUT_TEXT_THRESHOLD } from '../ChatPage';
import { ChatAttachmentController } from '../chat-page/ChatAttachmentController';
import { ChatPageUiController } from '../chat-page/ChatPageUiController';

function harness(isListView = false) {
  const doc = document;
  doc.body.innerHTML = `
    <button id="attachBtn" type="button">📎</button>
    <input type="file" id="attachInput" hidden multiple>
    <div id="attachPreview"></div>
    <textarea id="userInput" disabled></textarea>
    <button id="addMessageBtn" title="附加消息">+</button><div id="addMessageMenu"></div>
    <button id="sendBtn" disabled></button><div id="notReady"></div>`;
  const page = Object.create(ChatPage.prototype) as ChatPage & Record<string, unknown>;
  page['pendingFiles'] = [];
  const exporter = { exportBlob: vi.fn().mockResolvedValue({ success: true, path: 'result.txt' }) };
  const attachments = new ChatAttachmentController({
    renderer: {} as never,
    exporter: exporter as never,
    getPendingFiles: () => page['pendingFiles'] as never,
    isResponding: () => Boolean(page['activeResponseController']),
    syncAddMessageBtnIcon: (responding) => (page['syncAddMessageBtnIcon'] as (value: boolean) => void).call(page, responding),
  });
  page['attachments'] = attachments;
  page['handleSend'] = vi.fn().mockResolvedValue(undefined);
  const sessions = {
    isListView: () => isListView,
    newSession: vi.fn().mockResolvedValue('new-session'),
    showHistory: vi.fn(), exportCurrent: vi.fn(), clearCurrent: vi.fn(),
  };
  page['ui'] = new ChatPageUiController({
    attachments,
    memory: { showMemoryPanel: vi.fn() } as never,
    tasks: { showTaskPanel: vi.fn() } as never,
    sessions: sessions as never,
    plugins: { showPanel: vi.fn() } as never,
    promptController: { showPromptPanel: vi.fn() } as never,
    skills: { showPanel: vi.fn() } as never,
    tokenPanel: { open: vi.fn() } as never,
    roles: { toggleRoleMenu: vi.fn() } as never,
    getUseCase: () => page['useCase'] as never,
    getCurrentRole: () => 'chat',
    getActiveResponseController: () => (page['activeResponseController'] as AbortController | null) ?? null,
    handleSend: () => (page['handleSend'] as () => Promise<void>)(),
  });
  // renderAttachPreview 只碰 DOM，不碰 history/useCase
  return { doc, page, attachments, exporter, sessions };
}

describe('ChatPage 附件按钮早期绑定', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('bindEarlyUI() 无需 init 就能让按钮点开 file input', () => {
    const { doc, page } = harness();
    const btn = doc.getElementById('attachBtn') as HTMLButtonElement;
    const input = doc.getElementById('attachInput') as HTMLInputElement;
    const clickSpy = vi.fn();
    input.click = clickSpy;

    expect(btn.onclick).toBeNull();
    page.bindEarlyUI(); // 入口在 await resolveProxyUrl 之前调用
    expect(btn.onclick).not.toBeNull();
    btn.click();
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('重复绑定幂等：点一次只开一个文件选择器', () => {
    const { doc, page } = harness();
    const btn = doc.getElementById('attachBtn') as HTMLButtonElement;
    const input = doc.getElementById('attachInput') as HTMLInputElement;
    const clickSpy = vi.fn();
    input.click = clickSpy;
    page.bindEarlyUI();
    page.bindEarlyUI(); // init() 里还会再调一次
    btn.click();
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('change 事件把文件收进 pendingFiles 并渲染文件名（不含内容）', () => {
    const { doc, page } = harness();
    page.bindEarlyUI();
    const input = doc.getElementById('attachInput') as HTMLInputElement;
    const file = new File(['%PDF-1.4'], 'doc.pdf', { type: 'application/pdf' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.onchange?.(new Event('change') as never);
    const files = page['pendingFiles'] as Array<{ name: string }>;
    expect(files).toHaveLength(1);
    expect(files[0]!.name).toBe('doc.pdf');
    const preview = doc.getElementById('attachPreview')!;
    expect(preview.textContent).toContain('doc.pdf');
    expect(preview.textContent).not.toContain('%PDF');
    expect(preview.style.display).toBe('flex');
  });

  it('附件下载点击时交给文件导出器，而不是让 GeckoView 处理 data/blob 下载', async () => {
    const { doc, attachments, exporter } = harness();
    const blob = new Blob(['generated attachment'], { type: 'text/plain' });
    const bubble = doc.createElement('div');
    bubble.innerHTML = '<div class="message-body"></div>';
    attachments.renderMessageAttachments(bubble, [
      { kind: 'file', blob, mimeType: 'text/plain', label: 'result.txt' },
    ]);
    const link = bubble.querySelector<HTMLAnchorElement>('.msg-attachment-download')!;
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(exporter.exportBlob).toHaveBeenCalledWith(blob, 'result.txt'));
  });

  it('图片预览按可视区域适配，并支持双指捏合放大', () => {
    const { page, attachments } = harness();
    attachments.openImagePreview('data:image/png;base64,AA==', 'table.png');
    const overlay = document.querySelector<HTMLElement>('.chat-image-lightbox')!;
    const stage = overlay.querySelector<HTMLElement>('.chat-image-lightbox-stage')!;
    const image = overlay.querySelector<HTMLImageElement>('.chat-image-lightbox-image')!;
    Object.defineProperty(stage, 'clientWidth', { value: 360, configurable: true });
    Object.defineProperty(stage, 'clientHeight', { value: 640, configurable: true });
    Object.defineProperty(image, 'naturalWidth', { value: 1200, configurable: true });
    Object.defineProperty(image, 'naturalHeight', { value: 800, configurable: true });
    image.dispatchEvent(new Event('load'));
    expect(image.style.width).toBe('360px');
    expect(image.style.height).toBe('240px');

    const pointer = (type: string, id: number, x: number, y: number) => {
      const event = new Event(type, { bubbles: true });
      Object.defineProperties(event, {
        pointerId: { value: id }, pointerType: { value: 'touch' },
        button: { value: 0 }, clientX: { value: x }, clientY: { value: y },
      });
      stage.dispatchEvent(event);
    };
    stage.setPointerCapture = vi.fn();
    pointer('pointerdown', 1, 100, 100);
    pointer('pointerdown', 2, 200, 100);
    pointer('pointermove', 2, 300, 100);
    expect(image.style.transform).toContain('scale(2)');
    expect(overlay.querySelector('.chat-image-lightbox-zoom')?.textContent).toBe('200%');
    overlay.remove();
  });

  it('识别 CSV / TSV 表格粘贴，不把普通多行文本误判为表格', () => {
    expect(detectPastedTableFormat('台次,黑方,白方\n1,张三,李四')).toBe('csv');
    expect(detectPastedTableFormat('台次\t黑方\t白方\n1\t张三\t李四')).toBe('tsv');
    expect(detectPastedTableFormat('今天比赛\n天气很好')).toBeNull();
    expect(detectPastedTableFormat('姓名,备注\n张三,"来自上海,中国"')).toBe('csv');
  });

  it('粘贴 CSV 时生成 CSV 附件，保留原有简短指令且不把表格放进输入框', () => {
    const { doc, page, attachments } = harness();
    const input = doc.getElementById('userInput') as HTMLTextAreaElement;
    input.value = '请导入这份对阵表';
    const pasted = '台次,黑方,白方\n1,张三,李四';
    const event = new Event('paste', { cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { getData: () => pasted } });
    attachments.handlePaste(event as ClipboardEvent, input);
    expect(event.defaultPrevented).toBe(true);
    expect(input.value).toBe('请导入这份对阵表');
    const files = page['pendingFiles'] as File[];
    expect(files).toHaveLength(1);
    expect(files[0]!.name).toBe('粘贴表格.csv');
    expect(files[0]!.type).toContain('text/csv');
    expect(doc.getElementById('attachPreview')!.textContent).toContain('粘贴表格.csv');
  });

  it('普通长文本超过 1000 字符后转为 TXT 附件且不截断', async () => {
    const { page, doc, attachments } = harness();
    const input = doc.getElementById('userInput') as HTMLTextAreaElement;
    const content = '围'.repeat(LARGE_INPUT_TEXT_THRESHOLD + 1);
    input.value = content;
    attachments.handleInput(input);
    expect(input.value).toBe('');
    const files = page['pendingFiles'] as File[];
    expect(files).toHaveLength(1);
    expect(files[0]!.name).toBe('输入内容.txt');
    expect(await files[0]!.text()).toBe(content);
    expect(doc.getElementById('attachPreview')!.textContent).toContain('输入内容.txt');
  });

  it('syncReadyState 不再禁用附件按钮（没配 LLM 也能选文件）', () => {
    const { doc, page } = harness();
    const btn = doc.getElementById('attachBtn') as HTMLButtonElement;
    page['useCase'] = { isReady: () => false };
    (page['syncReadyState'] as () => void).call(page);
    expect((doc.getElementById('userInput') as HTMLTextAreaElement).disabled).toBe(true);
    expect((doc.getElementById('sendBtn') as HTMLButtonElement).disabled).toBe(true);
    expect(btn.disabled).toBe(false);
  });

  it('响应期间将＋切换为停止按钮，结束后恢复＋', () => {
    const { doc, page } = harness();
    page['useCase'] = { isReady: () => true };
    const button = doc.getElementById('addMessageBtn') as HTMLButtonElement;
    (page['syncReadyState'] as () => void).call(page);
    expect(button.textContent).toBe('+');
    expect(button.classList.contains('add-message-btn--stop')).toBe(false);

    page['activeResponseController'] = new AbortController();
    (page['syncReadyState'] as () => void).call(page);
    expect(button.textContent).toBe('■');
    expect(button.title).toBe('停止响应');
    expect(button.getAttribute('aria-label')).toBe('停止响应');
    expect(button.classList.contains('add-message-btn--stop')).toBe(true);
    expect((doc.getElementById('userInput') as HTMLTextAreaElement).disabled).toBe(true);

    page['activeResponseController'] = null;
    (page['syncReadyState'] as () => void).call(page);
    expect(button.textContent).toBe('+');
    expect(button.title).toBe('附加消息');
    expect(button.classList.contains('add-message-btn--stop')).toBe(false);
  });

  it('点击响应期间的停止按钮会中止当前响应，而不是打开附件菜单', () => {
    const { doc, page } = harness();
    page['useCase'] = { isReady: () => true };
    const controller = new AbortController();
    page['activeResponseController'] = controller;
    (page['ui'] as ChatPageUiController).bindUI();

    (doc.getElementById('addMessageBtn') as HTMLButtonElement).click();
    expect(controller.signal.aborted).toBe(true);
    expect(doc.getElementById('addMessageMenu')!.classList.contains('is-open')).toBe(false);
  });

  it('输入框有内容时加号按钮变为发送态（绿色➤）', () => {
    const { doc, page } = harness();
    page['useCase'] = { isReady: () => true };
    const input = doc.getElementById('userInput') as HTMLTextAreaElement;
    const button = doc.getElementById('addMessageBtn') as HTMLButtonElement;
    // 初始状态：空输入 → 加号
    (page['syncReadyState'] as () => void).call(page);
    expect(button.textContent).toBe('+');
    expect(button.classList.contains('add-message-btn--send')).toBe(false);
    // 输入内容后 → 发送态
    input.value = '你好';
    (page['syncAddMessageBtnIcon'] as (responding: boolean) => void).call(page, false);
    expect(button.textContent).toBe('➤');
    expect(button.title).toBe('发送');
    expect(button.getAttribute('aria-label')).toBe('发送');
    expect(button.classList.contains('add-message-btn--send')).toBe(true);
    expect(button.classList.contains('add-message-btn--stop')).toBe(false);
    // 清空后 → 恢复加号
    input.value = '';
    (page['syncAddMessageBtnIcon'] as (responding: boolean) => void).call(page, false);
    expect(button.textContent).toBe('+');
    expect(button.classList.contains('add-message-btn--send')).toBe(false);
  });

  it('响应中按钮优先显示停止态，即使输入框有内容', () => {
    const { doc, page } = harness();
    page['useCase'] = { isReady: () => true };
    const input = doc.getElementById('userInput') as HTMLTextAreaElement;
    const button = doc.getElementById('addMessageBtn') as HTMLButtonElement;
    input.value = '正在发送的消息';
    page['activeResponseController'] = new AbortController();
    (page['syncReadyState'] as () => void).call(page);
    expect(button.textContent).toBe('■');
    expect(button.classList.contains('add-message-btn--stop')).toBe(true);
    expect(button.classList.contains('add-message-btn--send')).toBe(false);
  });

  it('列表页首次发送先创建会话，但必须保留刚选择的附件', async () => {
    const { doc, page, sessions } = harness(true);
    const input = doc.getElementById('userInput') as HTMLTextAreaElement;
    input.value = '读一下这个文件';
    const sendOrder: string[] = [];
    sessions.newSession.mockImplementation(async () => {
      sendOrder.push('create-session');
      return 'new-session';
    });
    page['handleSend'] = async () => { sendOrder.push('send'); };
    (page['ui'] as ChatPageUiController).bindUI();

    (doc.getElementById('addMessageBtn') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(sendOrder).toEqual(['create-session', 'send']));

    expect(sessions.newSession).toHaveBeenCalledWith(true, true);
  });

  it('发送态点击按钮触发 handleSend 而非打开附件菜单', () => {
    const { doc, page } = harness();
    page['useCase'] = { isReady: () => true };
    const input = doc.getElementById('userInput') as HTMLTextAreaElement;
    input.value = '测试消息';
    // bindUI 会绑定 click 事件；mock handleSend 验证调用
    let sent = false;
    page['handleSend'] = async () => { sent = true; };
    (page['ui'] as ChatPageUiController).bindUI();
    (doc.getElementById('addMessageBtn') as HTMLButtonElement).click();
    expect(sent).toBe(true);
    expect(doc.getElementById('addMessageMenu')!.classList.contains('is-open')).toBe(false);
  });

  it('空输入时点击按钮仍打开附件菜单（非发送态）', () => {
    const { doc, page } = harness();
    page['useCase'] = { isReady: () => true };
    const input = doc.getElementById('userInput') as HTMLTextAreaElement;
    input.value = '';
    (page['ui'] as ChatPageUiController).bindUI();
    (doc.getElementById('addMessageBtn') as HTMLButtonElement).click();
    expect(doc.getElementById('addMessageMenu')!.classList.contains('is-open')).toBe(true);
  });
});
