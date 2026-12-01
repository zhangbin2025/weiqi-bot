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
