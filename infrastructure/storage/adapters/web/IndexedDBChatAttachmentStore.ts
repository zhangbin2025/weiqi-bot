import { IndexedDBFileAdapter } from './IndexedDBFileAdapter';
import type { ChatAttachment } from '../../../../application/chat/ChatAttachment';
import type { ChatAttachmentRef, IChatAttachmentStore } from '../../../../application/chat/ChatAttachmentStore';

/** 使用独立 IndexedDB 数据库保存聊天附件本体。 */
export class IndexedDBChatAttachmentStore implements IChatAttachmentStore {
  private readonly files: IndexedDBFileAdapter;
  private initialized = false;
  private initialization: Promise<void> | null = null;

  constructor(dbName = 'weiqi-chat-attachments') {
    this.files = new IndexedDBFileAdapter(dbName);
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    if (!this.initialization) {
      this.initialization = this.files.initialize().then(() => { this.initialized = true; })
        .catch((error) => { this.initialization = null; throw error; });
    }
    await this.initialization;
  }

  async save(attachment: ChatAttachment): Promise<ChatAttachmentRef> {
    await this.initialize();
    const id = globalThis.crypto?.randomUUID?.()
      ?? `attachment-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let blob: Blob;
    let mimeType: string;
    let originalFile: Blob | undefined;
    if (attachment.kind === 'pdf-images') {
      mimeType = 'application/pdf';
      blob = new Blob([JSON.stringify(attachment.pages)], { type: 'application/json' });
      const comma = attachment.originalDataUri.indexOf(',');
      if (comma < 0) throw new Error(`Invalid original PDF data URI: ${attachment.label}`);
      const binary = atob(attachment.originalDataUri.slice(comma + 1));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      originalFile = new Blob([bytes], { type: 'application/pdf' });
    } else if (attachment.kind === 'pdf-text') {
      mimeType = 'text/plain';
      blob = new Blob([attachment.text], { type: mimeType });
      if (attachment.originalDataUri) {
        const comma = attachment.originalDataUri.indexOf(',');
        if (comma < 0) throw new Error(`Invalid original PDF data URI: ${attachment.label}`);
        const binary = atob(attachment.originalDataUri.slice(comma + 1));
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        originalFile = new Blob([bytes], { type: 'application/pdf' });
      }
    } else if (attachment.kind === 'text-file') {
      mimeType = attachment.mimeType;
      blob = new Blob([attachment.text], { type: mimeType });
    } else if (attachment.kind === 'file') {
      mimeType = attachment.mimeType;
      blob = attachment.blob;
    } else {
      mimeType = attachment.mimeType;
      const comma = attachment.dataUri.indexOf(',');
      if (comma < 0) throw new Error(`Invalid attachment data URI: ${attachment.label}`);
      const header = attachment.dataUri.slice(0, comma);
      const payload = attachment.dataUri.slice(comma + 1);
      if (/;base64/i.test(header)) {
        const binary = atob(payload);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        blob = new Blob([bytes], { type: mimeType });
      } else {
        blob = new Blob([decodeURIComponent(payload)], { type: mimeType });
      }
    }
    await this.files.upload(`attachments/${id}`, blob);
    if (originalFile) await this.files.upload(`attachments/${id}.original`, originalFile);
    return {
      id, kind: attachment.kind, label: attachment.label, mimeType,
      ...(attachment.sourceUrl ? { sourceUrl: attachment.sourceUrl } : {}),
      ...(attachment.kind === 'file' && attachment.outputTaskId ? { outputTaskId: attachment.outputTaskId } : {}),
      ...(attachment.kind === 'file' && attachment.characters !== undefined ? { characters: attachment.characters } : {}),
      ...(originalFile ? { originalFileSize: originalFile.size } : {}),
      ...(attachment.kind === 'pdf-images' ? { pageCount: attachment.pages.length } : {}),
      size: blob.size,
    };
  }

  async load(ref: ChatAttachmentRef): Promise<ChatAttachment> {
    await this.initialize();
    const blob = await this.files.download(`attachments/${ref.id}`);
    if (ref.kind === 'pdf-images') {
      if (!ref.originalFileSize) throw new Error(`Original PDF missing: ${ref.label}`);
      const original = await this.files.download(`attachments/${ref.id}.original`);
      const bytes = new Uint8Array(await original.arrayBuffer());
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      }
      const pages = JSON.parse(await blob.text()) as Array<{ pageNumber: number; dataUri: string }>;
      return { kind: 'pdf-images', pages, originalDataUri: `data:application/pdf;base64,${btoa(binary)}`, label: ref.label, ...(ref.sourceUrl ? { sourceUrl: ref.sourceUrl } : {}) };
    }
    if (ref.kind === 'pdf-text') {
      let originalDataUri: string | undefined;
      if (ref.originalFileSize) {
        const original = await this.files.download(`attachments/${ref.id}.original`);
        const bytes = new Uint8Array(await original.arrayBuffer());
        let binary = '';
        for (let offset = 0; offset < bytes.length; offset += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
        }
        originalDataUri = `data:application/pdf;base64,${btoa(binary)}`;
      }
      return {
        kind: 'pdf-text', text: await blob.text(), label: ref.label,
        ...(ref.sourceUrl ? { sourceUrl: ref.sourceUrl } : {}),
        ...(originalDataUri ? { originalDataUri } : {}),
      };
    }
    if (ref.kind === 'text-file') return { kind: 'text-file', mimeType: ref.mimeType || blob.type || 'text/plain;charset=utf-8', text: await blob.text(), label: ref.label, ...(ref.sourceUrl ? { sourceUrl: ref.sourceUrl } : {}) };
    if (ref.kind === 'file') return { kind: 'file', mimeType: ref.mimeType || blob.type || 'application/octet-stream', blob, label: ref.label, ...(ref.outputTaskId ? { outputTaskId: ref.outputTaskId } : {}), ...(ref.characters !== undefined ? { characters: ref.characters } : {}) };
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    const mimeType = ref.mimeType || blob.type || 'application/octet-stream';
    const dataUri = `data:${mimeType};base64,${btoa(binary)}`;
    return ref.kind === 'image'
      ? { kind: 'image', mimeType, dataUri, label: ref.label, ...(ref.sourceUrl ? { sourceUrl: ref.sourceUrl } : {}) }
      : { kind: 'pdf-native', mimeType, dataUri, label: ref.label, ...(ref.sourceUrl ? { sourceUrl: ref.sourceUrl } : {}) };
  }

  async delete(ref: ChatAttachmentRef): Promise<void> {
    await this.initialize();
    await this.files.delete(`attachments/${ref.id}`);
    if (ref.originalFileSize) await this.files.delete(`attachments/${ref.id}.original`);
  }
}
