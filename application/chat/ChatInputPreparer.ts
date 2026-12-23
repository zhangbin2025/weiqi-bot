import type { ChatAttachment } from './ChatAttachment';
import { resourceFromFile, toDataUri } from './ResourceInput';
import { processImage, processPdf } from './ResourceProcessors';
import { convertPdfToImages, type PdfPageSelection } from './PdfImageConverter';

/** 本地附件的宿主输入形状（只用到 File 的这三个成员，便于测试注入） */
export interface LocalFileInput {
  name: string;
  type: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/**
 * 本地文件 → 待独立持久化的附件。
 * 用户已经明确给了文件，不需要模型「决定」读取，因此不走 tool_calls。
 * 失败逐个变一段可见文本（不假装读过），不阻断其余附件。
 */
export async function prepareLocalFiles(
  files: LocalFileInput[],
  pdfMode: 'text' | 'images' = 'text',
  selectPdfPages?: PdfPageSelection,
  onPdfProgress?: (filename: string, completed: number, total: number) => void,
): Promise<{ attachments: ChatAttachment[]; notes: string[] }> {
  const attachments: ChatAttachment[] = [];
  const notes: string[] = [];
  for (const file of files) {
    try {
      // CSV/TSV/TXT 是文本附件：保留完整 UTF-8 正文，直接作为独立 text part 交给模型，
      // 不经过图片/PDF sniff，也不把正文塞进聊天消息 content。
      const lowerName = file.name.toLowerCase();
      const isTextFile = /\.(?:txt|csv|tsv)$/.test(lowerName)
        || ['text/plain', 'text/csv', 'text/tab-separated-values'].includes(file.type.split(';')[0]!.toLowerCase());
      if (isTextFile) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const text = new TextDecoder('utf-8').decode(bytes);
        attachments.push({
          kind: 'text-file',
          mimeType: file.type || (lowerName.endsWith('.csv') ? 'text/csv' : lowerName.endsWith('.tsv') ? 'text/tab-separated-values' : 'text/plain'),
          text,
          label: file.name || '文本文件.txt',
        });
        continue;
      }
      const resource = await resourceFromFile(file);
      // 种类在统一输入里一次判定，不拿规范化后的 MIME 二次猜
      if (resource.kind === 'pdf') {
        if (pdfMode === 'images') {
          const converted = await convertPdfToImages(resource.bytes, selectPdfPages, (completed, total) => onPdfProgress?.(file.name, completed, total));
          attachments.push({
            kind: 'pdf-images',
            pages: converted.pages,
            originalDataUri: toDataUri(resource.bytes, 'application/pdf'),
            label: file.name,
          });
        } else {
          const result = await processPdf(resource, 'text');
          if (result.attachment) {
            attachments.push(result.attachment);
          } else {
            // 扫描版 PDF 没有文字层时，不能只把“无法提取”提示交给模型；
            // 自动回退为逐页图片，让视觉模型仍能读取原始页面内容。
            try {
              const converted = await convertPdfToImages(resource.bytes, selectPdfPages, (completed, total) =>
                onPdfProgress?.(file.name, completed, total));
              attachments.push({
                kind: 'pdf-images',
                pages: converted.pages,
                originalDataUri: toDataUri(resource.bytes, 'application/pdf'),
                label: file.name,
              });
              notes.push(`《${file.name}》：文字提取不可用（${result.detail}），已自动转换为 ${converted.pages.length} 页图片发送给模型。`);
            } catch (error) {
              const reason = error instanceof Error ? error.message : String(error);
              notes.push(`《${file.name}》：${result.detail}；自动转换页面图片失败：${reason}`);
            }
          }
        }
      } else if (resource.kind === 'image') {
        const r = processImage(resource);
        if (r.attachment) attachments.push(r.attachment);
      } else {
        notes.push(`《${file.name}》：不支持的文件类型（${file.type || '未知'}）`);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      notes.push(`《${file.name}》读取失败：${reason}`);
    }
  }
  return { attachments, notes };
}
