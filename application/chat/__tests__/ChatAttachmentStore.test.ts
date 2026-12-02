import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { IndexedDBChatAttachmentStore } from '../../../infrastructure/storage/adapters/web/IndexedDBChatAttachmentStore';

const png = 'data:image/png;base64,iVBORw0KGgo=';

describe('ChatAttachmentStore', () => {
  it('图片与原生 PDF 保存为独立 Blob，并可恢复为模型附件', async () => {
    const store = new IndexedDBChatAttachmentStore(`chat-attachment-test-${Date.now()}`);
    const image = await store.save({ kind: 'image', mimeType: 'image/png', dataUri: png, label: 'board.png', sourceUrl: 'https://example.com/board.png' });
    const pdf = await store.save({ kind: 'pdf-native', mimeType: 'application/pdf', dataUri: 'data:application/pdf;base64,JVBERi0=', label: 'doc.pdf' });

    expect(await store.load(image)).toMatchObject({ kind: 'image', mimeType: 'image/png', dataUri: png, label: 'board.png', sourceUrl: 'https://example.com/board.png' });
    expect(await store.load(pdf)).toMatchObject({ kind: 'pdf-native', mimeType: 'application/pdf', dataUri: 'data:application/pdf;base64,JVBERi0=', label: 'doc.pdf' });
    await store.delete(image);
    await expect(store.load(image)).rejects.toThrow('File not found');
  });

  it('生成文件作为普通聊天附件独立保存并可恢复下载内容', async () => {
    const store = new IndexedDBChatAttachmentStore(`chat-attachment-file-test-${Date.now()}`);
    const blob = new Blob(['<h1>报告</h1>'], { type: 'text/html;charset=utf-8' });
    const ref = await store.save({ kind: 'file', mimeType: blob.type, blob, label: 'report.html', outputTaskId: 'output-task-123', characters: 8 });
    expect(ref).not.toHaveProperty('blob');
    const restored = await store.load(ref);
    expect(restored.kind).toBe('file');
    if (restored.kind === 'file') {
      expect(restored.label).toBe('report.html');
      expect(restored.outputTaskId).toBe('output-task-123');
      expect(restored.characters).toBe(8);
      expect(await restored.blob.text()).toBe('<h1>报告</h1>');
    }
    await store.delete(ref);
  });

  it('CSV 文本附件独立保存，历史恢复后保留完整正文与 MIME', async () => {
    const store = new IndexedDBChatAttachmentStore(`chat-attachment-csv-test-${Date.now()}`);
    const text = '台次,黑方,白方\n1,张三,李四';
    const ref = await store.save({ kind: 'text-file', mimeType: 'text/csv;charset=utf-8', text, label: '第一轮.csv' });
    expect(ref).toMatchObject({ kind: 'text-file', label: '第一轮.csv', mimeType: 'text/csv;charset=utf-8' });
    expect(ref).not.toHaveProperty('text');
    expect(await store.load(ref)).toEqual({ kind: 'text-file', mimeType: 'text/csv;charset=utf-8', text, label: '第一轮.csv' });
    await store.delete(ref);
  });


  it('PDF 页面图片作为内部附件持久化，原始 PDF 可下载且恢复后模型只收到页面图片', async () => {
    const store = new IndexedDBChatAttachmentStore(`chat-attachment-pages-test-${Date.now()}`);
    const originalDataUri = 'data:application/pdf;base64,JVBERi0=';
    const pages = [
      { pageNumber: 1, dataUri: 'data:image/png;base64,cGFnZTE=' },
      { pageNumber: 3, dataUri: 'data:image/png;base64,cGFnZTM=' },
    ];
    const ref = await store.save({ kind: 'pdf-images', pages, originalDataUri, label: 'pairings.pdf' });
    expect(ref).toMatchObject({ kind: 'pdf-images', label: 'pairings.pdf', pageCount: 2 });
    expect(ref.originalFileSize).toBeGreaterThan(0);
    const restored = await store.load(ref);
    expect(restored).toEqual({ kind: 'pdf-images', pages, originalDataUri, label: 'pairings.pdf' });
    await store.delete(ref);
    await expect(store.load(ref)).rejects.toThrow('File not found');
  });

  it('PDF 提取文本与原始 PDF 分开保存，历史可预览/下载原文件', async () => {
    const store = new IndexedDBChatAttachmentStore(`chat-attachment-text-test-${Date.now()}`);
    const text = '这是 PDF 的完整提取文本';
    const originalDataUri = 'data:application/pdf;base64,JVBERi0=';
    const ref = await store.save({ kind: 'pdf-text', text, label: 'rules.pdf', sourceUrl: 'https://example.com/rules.pdf', originalDataUri });
    expect(ref).not.toHaveProperty('text');
    expect(ref.originalFileSize).toBeGreaterThan(0);
    expect(await store.load(ref)).toEqual({ kind: 'pdf-text', text, label: 'rules.pdf', sourceUrl: 'https://example.com/rules.pdf', originalDataUri });
    await store.delete(ref);
  });
});
