import type { ChatAttachment } from './ChatAttachment';

/** 持久化在会话消息中的轻量附件引用。 */
export interface ChatAttachmentRef {
  id: string;
  kind: ChatAttachment['kind'];
  label: string;
  mimeType?: string;
  sourceUrl?: string;
  /** 文字模式 PDF 仍保留原始 PDF，供聊天记录预览/下载。 */
  originalFileSize?: number;
  /** 生成文件关联的 Output 任务，供后续格式转换继续引用。 */
  outputTaskId?: string;
  size: number;
}

export type ChatAttachmentEntry = ChatAttachment | ChatAttachmentRef;

/** 应用层只依赖抽象；具体存储由平台适配器提供。 */
export interface IChatAttachmentStore {
  save(attachment: ChatAttachment): Promise<ChatAttachmentRef>;
  load(ref: ChatAttachmentRef): Promise<ChatAttachment>;
  delete(ref: ChatAttachmentRef): Promise<void>;
}

export function isChatAttachmentRef(value: ChatAttachmentEntry): value is ChatAttachmentRef {
  return 'id' in value && typeof value.id === 'string' && !('dataUri' in value) && !('text' in value);
}
