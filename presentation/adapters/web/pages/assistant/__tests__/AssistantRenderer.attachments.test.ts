import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AssistantRenderer } from '../AssistantRenderer';

describe('AssistantRenderer output attachments', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="chatContainer"></div>';
    Element.prototype.scrollIntoView = vi.fn();
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:test-output'),
      revokeObjectURL: vi.fn(),
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('文件生成进度使用独立节点，不受普通打字提示隐藏和流式消息影响', () => {
    const renderer = new AssistantRenderer();
    renderer.showTyping();
    renderer.showOutputProgress('正在生成 试题.md · 1,286 字');
    renderer.hideTyping();
    expect(document.querySelector('#outputProgressIndicator .typing-label')?.textContent)
      .toBe('正在生成 试题.md · 1,286 字');

    renderer.showTyping();
    renderer.showOutputProgress('正在生成 试题.md · 2,572 字');
    expect(document.querySelector('#outputProgressIndicator .typing-label')?.textContent)
      .toBe('正在生成 试题.md · 2,572 字');
    expect(document.getElementById('typingIndicator')).not.toBeNull();

    renderer.hideOutputProgress();
    expect(document.getElementById('outputProgressIndicator')).toBeNull();
  });

  it('Markdown 预览窗口居中，标题栏固定，正文区域独立滚动', () => {
    const renderer = new AssistantRenderer();
    const showModal = vi.fn();
    HTMLDialogElement.prototype.showModal = showModal;
    vi.spyOn(renderer as unknown as { renderMarkdownContent: (...args: unknown[]) => Promise<void> }, 'renderMarkdownContent')
      .mockResolvedValue();

    renderer.previewFile(new Blob(['# Preview'], { type: 'text/markdown' }), 'preview.md');

    const dialog = document.querySelector<HTMLDialogElement>('.msg-file-preview-dialog');
    expect(dialog).not.toBeNull();
    expect(dialog?.classList.contains('chat-markdown-preview-dialog')).toBe(true);
    expect(dialog?.classList.contains('chat-markdown-preview-dialog')).toBe(true); // CSS 使用黑色遮罩，文档阅读区保持白底
    const header = dialog?.firstElementChild as HTMLElement;
    expect(header.classList.contains('chat-markdown-preview-toolbar')).toBe(true);
    expect(header.querySelector('button')?.textContent).toBe('关闭');
    const stage = dialog?.lastElementChild as HTMLElement;
    expect(stage.classList.contains('chat-markdown-preview-stage')).toBe(true);
    expect(stage.firstElementChild?.classList.contains('chat-markdown-preview-content')).toBe(true);
    expect(showModal).toHaveBeenCalledOnce();
  });

  it('将文件附件直接渲染到对应助手消息，不依赖最近消息指针或容器末尾节点', async () => {
    const renderer = new AssistantRenderer();
    renderer.beginPluginTrace('访问过程');
    renderer.showTyping();
    const file = {
      kind: 'file' as const, blob: new Blob(['exam content'], { type: 'text/markdown' }),
      mimeType: 'text/markdown', label: '深圳中考英语模拟笔试.md', outputTaskId: 'task-e2e', characters: 1286,
    };
    await renderer.renderMessage('文件已生成。', false, null, null, undefined, undefined, false,
      undefined, undefined, undefined, undefined, [file]);
    renderer.hideTyping();
    renderer.finishPluginTrace(true);
    // 页面可能还存在状态提示等非消息节点；附件应在 renderMessage 内绑定到确切消息。
    const status = document.createElement('div');
    status.className = 'status';
    document.getElementById('chatContainer')?.append(status);

    const card = document.querySelector('.message.assistant .msg-attachment-card--file');
    expect(card).not.toBeNull();
    expect(card?.querySelector('.msg-attachment-file-name')?.textContent).toBe('深圳中考英语模拟笔试.md');
    expect(card?.querySelector('.msg-attachment-meta')?.textContent).toBe('1,286 字');
    expect(card?.querySelector('button')?.textContent).toBe('预览');
    const download = card?.querySelector<HTMLAnchorElement>('a[download]');
    expect(download?.download).toBe('深圳中考英语模拟笔试.md');
    expect(download?.href).toBe('blob:test-output');
    expect(download?.textContent).toBe('下载');
  });
});
