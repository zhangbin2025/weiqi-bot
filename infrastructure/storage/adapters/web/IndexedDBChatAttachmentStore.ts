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
    if (attachment.kind === 'pdf-text') {
      mimeType = 'text/plain';
      blob = new Blob([attachment.text], { type: mimeType });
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
    return {
      id, kind: attachment.kind, label: attachment.label, mimeType,
      ...(attachment.kind === 'pdf-text' && attachment.sourceUrl ? { sourceUrl: attachment.sourceUrl } : {}),
      size: blob.size,
    };
  }

  async load(ref: ChatAttachmentRef): Promise<ChatAttachment> {
    await this.initialize();
    const blob = await this.files.download(`attachments/${ref.id}`);
    if (ref.kind === 'pdf-text') {
      return {
        kind: 'pdf-text', text: await blob.text(), label: ref.label,
        ...(ref.sourceUrl ? { sourceUrl: ref.sourceUrl } : {}),
      };
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    const mimeType = ref.mimeType || blob.type || 'application/octet-stream';
    const dataUri = `data:${mimeType};base64,${btoa(binary)}`;
    return ref.kind === 'image'
      ? { kind: 'image', mimeType, dataUri, label: ref.label }
      : { kind: 'pdf-native', mimeType, dataUri, label: ref.label };
  }

  async delete(ref: ChatAttachmentRef): Promise<void> {
    await this.initialize();
    await this.files.delete(`attachments/${ref.id}`);
  }
}
