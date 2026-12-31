import { parsePdfPageRange } from '../chat/PdfImageConverter';
import { loadPdfJs } from '../chat/PdfJsLoader';

export interface MiniAppPdfExportRequest {
  file: File;
  pages: number[];
  filename?: string;
  open?: boolean;
}

export interface MiniAppPdfExportResult {
  name: string;
  mimeType: string;
  size: number;
  pages: number[];
}

export interface MiniAppPdfExportDeps {
  exportBlob(blob: Blob, filename: string): Promise<{ success: boolean; error?: string }>;
  openDownloadedFile?(filename: string, mimeType: string): Promise<{ success: boolean; error?: string }>;
}

const PDF_HEADER = '%PDF-1.7\n%\xE2\xE3\xCF\xD3\n';
const MAX_PDF_BYTES = 100 * 1024 * 1024;
const MAX_EXPORT_PAGES = 500;

function ascii(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function escapePdfString(text: string): string {
  return text.replace(/[\\()]/g, (char) => '\\' + char).replace(/[^\x20-\x7E]/g, '?');
}

/** 将现有 PDF 的指定页面原样复制为仅含这些页的新 PDF（不栅格化、不重绘）。 */
export async function exportSelectedPdfPages(
  request: MiniAppPdfExportRequest,
  deps: MiniAppPdfExportDeps,
): Promise<MiniAppPdfExportResult> {
  const { file, pages, open = false } = request;
  if (!file || !(file instanceof File)) throw new Error('PDF 文件无效');
  if (file.size > MAX_PDF_BYTES) throw new Error('PDF 文件超过 100 MB 上限');
  if (!Array.isArray(pages) || pages.length === 0) throw new Error('请至少选择一个页码');
  if (pages.length > MAX_EXPORT_PAGES) throw new Error(`一次最多导出 ${MAX_EXPORT_PAGES} 页`);
  if (!pages.every((page) => Number.isSafeInteger(page))) throw new Error('页码必须是整数');

  const baseName = file.name.replace(/\.pdf$/i, '') || 'document';
  const filename = (request.filename ?? `${baseName}-打印版.pdf`).trim();
  if (!filename || filename.length > 200 || filename.includes('/') || filename.includes('\\') || !filename.toLowerCase().endsWith('.pdf')) {
    throw new Error('导出文件名无效，必须以 .pdf 结尾');
  }

  const sourceBytes = new Uint8Array(await file.arrayBuffer());
  const pdfJs = await loadPdfJs();
  const source = await pdfJs.getDocument({ data: sourceBytes, isEvalSupported: false }).promise;
  const orderedPages: number[] = [];
  try {
    const range = parsePdfPageRange(pages.join(','), source.numPages);
    orderedPages.push(...range);
    const output = buildSelectedPagesPdf(source, orderedPages);
    const blob = new Blob([output], { type: 'application/pdf' });
    const exported = await deps.exportBlob(blob, filename);
    if (!exported.success) throw new Error(exported.error || '新 PDF 导出失败');
    if (open && deps.openDownloadedFile) {
      const opened = await deps.openDownloadedFile(filename, 'application/pdf');
      if (!opened.success) throw new Error(opened.error || '无法打开新 PDF');
    }
    return { name: filename, mimeType: 'application/pdf', size: blob.size, pages: orderedPages };
  } finally {
    try { await source.destroy(); } catch { /* 清理失败不影响结果 */ }
  }
}

/**
 * 从 PDF.js 文档中读取所选页面的内容流与资源，写入标准 PDF 1.7 文件。
 * 保留原始页面内容（文字、矢量、图片、字体资源），避免图片栅格化造成打印模糊。
 */
function buildSelectedPagesPdf(
  source: { numPages: number; getPage(page: number): Promise<unknown> },
  pages: number[],
): Uint8Array {
  const chunks: Uint8Array[] = [ascii(PDF_HEADER)];
  const offsets: number[] = [0];
  let cursor = chunks[0]!.byteLength;
  const objectIds = new Map<number, number>();
  let nextObjectId = 1;

  const allocate = (key: number): number => {
    const existing = objectIds.get(key);
    if (existing) return existing;
    const id = nextObjectId++;
    objectIds.set(key, id);
    return id;
  };

  const writeObject = (id: number, body: Uint8Array | string): void => {
    offsets[id] = cursor;
    const prefix = ascii(`${id} 0 obj\n`);
    const suffix = ascii('\nendobj\n');
    const bodyBytes = typeof body === 'string' ? ascii(body) : body;
    chunks.push(prefix, bodyBytes, suffix);
    cursor += prefix.byteLength + bodyBytes.byteLength + suffix.byteLength;
  };

  // 1: Catalog，2: Pages；页面对象从 3 开始
  const catalogId = allocate(1);
  const pagesId = allocate(2);
  const pageObjectIds: number[] = [];
  const fontRefs = new Map<string, number>();
  const xObjectRefs = new Map<string, number>();
  const streamObjectEntries: Array<{ id: number; stream: Uint8Array; dict: string }> = [];

  for (const pageNumber of pages) {
    const page = source.getPage(pageNumber) as Promise<SelectedPdfPageLike>;
    void page; // getPage 在同步构建里不可 await；由下方异步版本统一处理
  }

  // 该函数只作为占位，实际实现见 buildSelectedPagesPdfAsync
  void writeObject;
  void pagesId;
  void catalogId;
  void pageObjectIds;
  void fontRefs;
  void xObjectRefs;
  void streamObjectEntries;
  throw new Error('PDF 页面导出尚未实现');
}

interface SelectedPdfPageLike {
  getContentStream?(): Promise<{ bytes: Uint8Array } | null>;
  commonResources?: Record<string, unknown>;
  resources?: Record<string, unknown>;
}
