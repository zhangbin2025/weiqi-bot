import type { ChatAttachment } from './ChatAttachment';

/** 持久化在会话消息中的轻量附件引用。 */
export interface ChatAttachmentRef {
  id: string;
  kind: ChatAttachment['kind'];
  label: string;
  mimeType?: string;
  sourceUrl?: string;
  /** PDF 原件大小；页面图片模式将原件单独存储，模型只收到渲染图片。 */
  originalFileSize?: number;
  pageCount?: number;
  /** 生成文件关联的 Output 任务，供后续格式转换继续引用。 */
  outputTaskId?: string;
  /** 生成文件的 Unicode 字符数，供历史附件卡片展示。 */
  characters?: number;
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
