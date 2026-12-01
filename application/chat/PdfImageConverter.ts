/**
 * PDF 页面转图片：在浏览器端使用本地懒加载的 PDF.js，不把 PDF 原件发送给模型。
 * @module application/chat/PdfImageConverter
 */

import { loadPdfJs, type PdfJsPageLike } from './PdfJsLoader';

export const PDF_IMAGE_DPI = 180;
export const PDF_AUTO_PAGE_LIMIT = 30;
const MAX_RENDER_EDGE = 2200;

interface PdfPage extends PdfJsPageLike {}

export interface PdfPageImage {
  pageNumber: number;
  dataUri: string;
}
export interface PdfImageConversion {
  pageCount: number;
  pages: PdfPageImage[];
}
export type PdfPageSelection = (pageCount: number, defaultLimit: number) => Promise<string | null>;

/** 解析用户输入的页码表达式，去重并按原 PDF 页序排序。 */
export function parsePdfPageRange(raw: string, pageCount: number): number[] {
  const selected = new Set<number>();
  for (const part of raw.split(',')) {
    const token = part.trim();
    if (!token) continue;
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(token);
    if (!match) throw new Error(`页码范围格式无效：${token}`);
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    if (start < 1 || end < start || end > pageCount) throw new Error(`页码必须在 1-${pageCount} 之间：${token}`);
    for (let page = start; page <= end; page++) selected.add(page);
  }
  if (!selected.size) throw new Error('请至少选择一个页码');
  return [...selected].sort((a, b) => a - b);
}

/** 逐页串行渲染，及时释放 Canvas；超 30 页必须由用户明确选择范围。 */
export async function convertPdfToImages(
  bytes: Uint8Array,
  selectPages?: PdfPageSelection,
  onProgress?: (completed: number, total: number) => void,
): Promise<PdfImageConversion> {
  const pdfJs = await loadPdfJs();
  // 用户上传的 PDF 属于不可信输入；关闭 PDF.js 的动态 eval 路径，避免文档触发脚本执行。
  const pdf = await pdfJs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;
  try {
    let pageNumbers: number[];
    if (pdf.numPages > PDF_AUTO_PAGE_LIMIT) {
      if (!selectPages) throw new Error(`PDF 共 ${pdf.numPages} 页，超过自动转换上限 ${PDF_AUTO_PAGE_LIMIT} 页，需要选择页码范围`);
      const range = await selectPages(pdf.numPages, PDF_AUTO_PAGE_LIMIT);
      if (range === null) throw new Error('已取消 PDF 页面转换');
      pageNumbers = parsePdfPageRange(range, pdf.numPages);
    } else {
      pageNumbers = Array.from({ length: pdf.numPages }, (_, index) => index + 1);
    }

    const pages: PdfPageImage[] = [];
    onProgress?.(0, pageNumbers.length);
    for (let index = 0; index < pageNumbers.length; index++) {
      const pageNumber = pageNumbers[index]!;
      const page = await pdf.getPage(pageNumber);
      const scale = PDF_IMAGE_DPI / 72;
      const initial = page.getViewport({ scale });
      const edgeScale = Math.min(1, MAX_RENDER_EDGE / Math.max(initial.width, initial.height));
      const viewport = edgeScale < 1 ? page.getViewport({ scale: scale * edgeScale }) : initial;
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error(`无法创建第 ${pageNumber} 页的图片画布`);
      try {
        await page.render({ canvasContext: context, viewport }).promise;
        pages.push({ pageNumber, dataUri: canvas.toDataURL('image/png') });
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
      onProgress?.(index + 1, pageNumbers.length);
    }
    return { pageCount: pdf.numPages, pages };
  } finally {
    try { await pdf.destroy(); } catch { /* 清理失败不覆盖转换结果 */ }
  }
}
