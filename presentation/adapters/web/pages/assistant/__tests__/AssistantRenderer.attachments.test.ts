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

  it('将文件附件直接渲染到对应助手消息，不依赖最近消息指针或容器末尾节点', async () => {
    const renderer = new AssistantRenderer();
    renderer.beginPluginTrace('访问过程');
    renderer.showTyping();
    const file = {
      kind: 'file' as const, blob: new Blob(['exam content'], { type: 'text/markdown' }),
      mimeType: 'text/markdown', label: '深圳中考英语模拟笔试.md', outputTaskId: 'task-e2e',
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
    const download = card?.querySelector<HTMLAnchorElement>('a[download]');
    expect(download?.download).toBe('深圳中考英语模拟笔试.md');
    expect(download?.href).toBe('blob:test-output');
    expect(download?.textContent).toBe('下载');
  });
});
