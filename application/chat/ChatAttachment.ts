/**
 * 模型请求使用的附件本体类型与重放逻辑
 * @module application/chat/ChatAttachment
 *
 * 附件本体不再写入会话历史：IChatAttachmentStore 负责抽象，IndexedDB 适配器负责独立持久化，
 * ChatMessage 只保存 ChatAttachmentRef；请求边界按当前会话完整消息解析引用。
 * 本文件的 ChatAttachment 仅代表已解析、可交给模型的运行时附件。
 *
 * 附件不计入 CONTEXT_LIMITS 的文本字符预算，避免裁断图片/PDF数据。
 */

import type { ModelPart } from '../model/IModelGateway';

export type ChatAttachment =
  /** 端侧抽出的 PDF 文字层（文本，可直接进上下文） */
  | { kind: 'pdf-text'; text: string; label: string; sourceUrl?: string; originalDataUri?: string }
  /** PDF 页面图片作为模型输入；原始 PDF 仅用于用户下载，不发送给模型。 */
  | { kind: 'pdf-images'; pages: Array<{ pageNumber: number; dataUri: string }>; originalDataUri: string; label: string; sourceUrl?: string }
  /** 原生 PDF 的 base64（兼容历史记录） */
  | { kind: 'pdf-native'; mimeType: string; dataUri: string; label: string; sourceUrl?: string }
  /** 图片的 base64（送 vision 端点） */
  | { kind: 'image'; mimeType: string; dataUri: string; label: string; sourceUrl?: string }
  /** 用户上传或粘贴生成的文本文件；正文独立持久化，按完整文本进入模型上下文。 */
  | { kind: 'text-file'; mimeType: string; text: string; label: string; sourceUrl?: string }
  /** 宿主生成的可下载文件附件；Blob 仅存在运行时，历史只保存引用。 */
  | { kind: 'file'; mimeType: string; blob: Blob; label: string; sourceUrl?: string; outputTaskId?: string; characters?: number };

/** 展示用摘要：历史气泡 / 会话列表只显示这个，绝不打印 base64 正文 */
export function describeAttachment(a: { kind: ChatAttachment['kind']; label: string }): string {
  switch (a.kind) {
    case 'pdf-text': return `📄 ${a.label}（已提取文字）`;
    case 'pdf-native': return `📄 ${a.label}（原文）`;
    case 'pdf-images': return `📄 ${a.label}（页面图片）`;
    case 'image': return `🖼️ ${a.label}`;
    case 'text-file': return `${/\.(?:csv|tsv)$/i.test(a.label) ? '📊' : '📄'} ${a.label}`;
    case 'file': return `📎 ${a.label}${'outputTaskId' in a && a.outputTaskId ? `（输出任务 ID：${a.outputTaskId}）` : ''}`;
  }
}

/**
 * 历史附件 → 模型多模态片段。
 * pdf-text 生成带来源标注的 text part；image/pdf-images 生成对应 image part；pdf-native 仅兼容旧历史。
 * 文本附件原样给模型（不按 maxCharsPerMessage 裁剪）——见上方数值口径。
 * 调用方负责把结果合并进消息的 ModelPart[]。
 */
export function attachmentsToModelParts(attachments: ChatAttachment[]): ModelPart[] {
  const parts: ModelPart[] = [];
  for (const a of attachments) {
    switch (a.kind) {
      case 'pdf-text': {
        const source = a.sourceUrl ? `\n来源：${a.sourceUrl}` : '';
        parts.push({
          type: 'text',
          text: `[此前读取的 PDF《${a.label}》文字内容]\n${a.text}${source}`,
        });
        break;
      }
      case 'pdf-native':
        parts.push({ type: 'file', uri: a.dataUri, mimeType: a.mimeType, label: a.label });
        break;
      case 'pdf-images':
        for (const page of a.pages) {
          parts.push({ type: 'image', uri: page.dataUri, mimeType: 'image/png', label: `${a.label} 第 ${page.pageNumber} 页` });
        }
        break;
      case 'image':
        parts.push({ type: 'image', uri: a.dataUri, mimeType: a.mimeType, label: a.label });
        break;
      case 'text-file':
        parts.push({
          type: 'text',
          text: `${/\.csv$/i.test(a.label) || /\.tsv$/i.test(a.label)
            ? `[用户附加的表格文件《${a.label}》，以下为完整原始表格内容]`
            : `[用户附加的文本文件《${a.label}》，以下为完整原文]`}\n${a.text}`,
        });
        break;
      case 'file':
        parts.push({ type: 'text', text: `[此前生成的文件附件：${a.label}${a.outputTaskId ? `；输出任务 ID：${a.outputTaskId}` : ''}。如需转换格式，可基于该任务 ID 调用 format_convert。]` });
        break;
    }
  }
  return parts;
}
