import { parsePdfPageRange, PDF_IMAGE_DPI } from '../chat/PdfImageConverter';
import { loadPdfJs, type PdfJsPageLike } from '../chat/PdfJsLoader';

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

const PDF_HEADER = '%PDF-1.4\n%PDF-EXPORT\n';
const MAX_PDF_BYTES = 100 * 1024 * 1024;
const MAX_EXPORT_PAGES = 500;
const MAX_RENDER_EDGE = 2200;
const JPEG_QUALITY = 0.95;

function ascii(text: string): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(text);
  const buffer = new ArrayBuffer(encoded.byteLength);
  new Uint8Array(buffer).set(encoded);
  return new Uint8Array(buffer);
}

function concatBytes(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const buffer = new ArrayBuffer(total);
  const out = new Uint8Array(buffer);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function canvasToJpegBytes(canvas: HTMLCanvasElement): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) { reject(new Error('PDF 页面图片编码失败')); return; }
      blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject);
    }, 'image/jpeg', JPEG_QUALITY);
  });
}

/** 将所选 PDF 页面渲染为高分辨率 JPEG 后组装成新的单文件 PDF，供打印。 */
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
  try {
    const orderedPages = parsePdfPageRange(pages.join(','), source.numPages);
    const rendered: Array<{ jpeg: Uint8Array<ArrayBuffer>; width: number; height: number }> = [];
    for (const pageNumber of orderedPages) {
      const page = await source.getPage(pageNumber) as PdfJsPageLike;
      const scale = PDF_IMAGE_DPI / 72;
      const initial = page.getViewport({ scale });
      const edgeScale = Math.min(1, MAX_RENDER_EDGE / Math.max(initial.width, initial.height));
      const viewport = edgeScale < 1 ? page.getViewport({ scale: scale * edgeScale }) : initial;
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error(`无法创建第 ${pageNumber} 页的画布`);
      try {
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: context, viewport }).promise;
        rendered.push({ jpeg: await canvasToJpegBytes(canvas), width: canvas.width, height: canvas.height });
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    }
    const output = buildJpegPdf(rendered);
    const blob = new Blob([output.buffer as ArrayBuffer], { type: 'application/pdf' });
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

interface RenderedPage {
  jpeg: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}

/** 极简 PDF 1.4 写器：每页一张 JPEG 图像，保留原始页面宽高比与顺序。 */
function buildJpegPdf(pages: RenderedPage[]): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [ascii(PDF_HEADER)];
  const offsets: number[] = [0];
  let cursor = chunks[0]!.byteLength;

  const writeObject = (id: number, body: Uint8Array | string): void => {
    offsets[id] = cursor;
    const prefix = ascii(`${id} 0 obj\n`);
    const suffix = ascii('\nendobj\n');
    const bytes = typeof body === 'string' ? ascii(body) : body;
    chunks.push(prefix, bytes, suffix);
    cursor += prefix.byteLength + bytes.byteLength + suffix.byteLength;
  };

  const pageIds: number[] = [];
  const imageIds: number[] = [];
  const contentIds: number[] = [];
  for (let index = 0; index < pages.length; index++) {
    pageIds.push(3 + index * 3);
    contentIds.push(4 + index * 3);
    imageIds.push(5 + index * 3);
  }
  writeObject(1, '<< /Type /Catalog /Pages 2 0 R >>');
  writeObject(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`);

  pages.forEach((page, index) => {
    const pageId = pageIds[index]!;
    const contentId = contentIds[index]!;
    const imageId = imageIds[index]!;
    writeObject(pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width} ${page.height}] `
      + `/Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    const content = ascii(`q\n${page.width} 0 0 ${page.height} 0 0 cm\n/Im0 Do\nQ\n`);
    writeObject(contentId, concatBytes([
      ascii(`<< /Length ${content.byteLength} >>\nstream\n`),
      content,
      ascii('\nendstream'),
    ]));
    writeObject(imageId, concatBytes([
      ascii(`<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} `
        + `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.byteLength} >>\nstream\n`),
      page.jpeg,
      ascii('\nendstream'),
    ]));
  });

  const xrefOffset = cursor;
  const objectCount = imageIds[imageIds.length - 1] ?? 2;
  const xrefLines = [`xref\n0 ${objectCount + 1}\n0000000000 65535 f \n`];
  for (let id = 1; id <= objectCount; id++) {
    xrefLines.push(`${String(offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`);
  }
  const trailer = `trailer\n<< /Size ${objectCount + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(ascii(xrefLines.join('') + trailer));
  return concatBytes(chunks);
}
