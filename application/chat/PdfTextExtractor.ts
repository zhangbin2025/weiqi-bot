import { loadPdfJs } from './PdfJsLoader';

/**
 * PDF 端侧抽文本（PDF.js 本地打包版）
 * @module application/chat/PdfTextExtractor
 *
 * PDF.js 与 worker 均由 Vite 本地打包，首次调用时懒加载，不依赖全局变量或 CDN。
 * 不复用 services/pdf/PdfMatchParser.ts —— 那是对阵表业务解析器，带布局/正则规则。
 *
 * 边界（如实说明，不假装读过）：
 * - 只抽文字层：扫描版 PDF（纯图）、版式复杂的多栏/表格会丢内容或顺序。
 * - 抽不出文字时返回空文本，由调用方决定降级到原生 PDF 或明确告知模型。
 * - 页数与字符都不设新阈值：整份抽完，观察文本由 WebToolLoop 沿用
 *   CONTEXT_LIMITS 裁剪（同一套口径，不新增常数）。
 */

export interface PdfTextResult {
  text: string;
  pages: number;
  /** 是否整份都没抽到文字（扫描件/纯图）——调用方据此决定是否降级 */
  empty: boolean;
}

/**
 * 逐页抽文本，页间用空行分隔。pdf.js 的 getTextContent().items 顺序即阅读顺序，
 * 不做坐标重建（那是 PdfMatchParser 的业务逻辑，通用抽取不假设版式）。
 */
export async function extractPdfText(bytes: Uint8Array): Promise<PdfTextResult> {
  const lib = await loadPdfJs();
  // PDF.js 接受 Uint8Array；传副本避免库内部 transfer/detach 影响调用方
  const data = new Uint8Array(bytes);
  // PDF 是不可信输入；与图片转换路径一样，始终关闭 PDF.js 动态 eval。
  const pdf = await lib.getDocument({ data, isEvalSupported: false }).promise;
  try {
    const pages: string[] = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      if (!page.getTextContent) throw new Error('PDF.js 页面不支持文字层提取');
      const content = await page.getTextContent();
      const line = content.items
        .map((it) => (typeof it.str === 'string' ? it.str : ''))
        .filter((s) => s.trim())
        .join(' ')
        .trim();
      if (line) pages.push(`[第 ${p} 页]\n${line}`);
    }
    const text = pages.join('\n\n');
    return { text, pages: pdf.numPages, empty: text.length === 0 };
  } finally {
    try { await pdf.destroy(); } catch { /* 释放失败不影响已抽出的文本 */ }
  }
}
