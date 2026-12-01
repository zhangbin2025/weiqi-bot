import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  convertPdfToImages, parsePdfPageRange, PDF_AUTO_PAGE_LIMIT, PDF_IMAGE_DPI,
} from '../PdfImageConverter';
import { attachmentsToModelParts } from '../ChatAttachment';

function installPdfJs(pageCount: number) {
  const rendered: number[] = [];
  const destroyed = vi.fn(async () => undefined);
  const getPage = vi.fn(async (pageNumber: number) => ({
    getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
    render: ({ canvasContext }: { canvasContext: CanvasRenderingContext2D }) => ({
      promise: Promise.resolve().then(() => {
        rendered.push(pageNumber);
        (canvasContext as unknown as { pageNumber: number }).pageNumber = pageNumber;
      }),
    }),
  }));
  const getDocument = vi.fn((options: { isEvalSupported?: boolean }) => {
    if (options.isEvalSupported !== false) throw new Error('PDF.js eval must be disabled');
    return { promise: Promise.resolve({ numPages: pageCount, getPage, destroy: destroyed }) };
  });
  vi.stubGlobal('pdfjsLib', {
    GlobalWorkerOptions: { workerSrc: '' },
    getDocument,
  });
  const canvases: Array<{ width: number; height: number }> = [];
  vi.stubGlobal('document', {
    createElement: () => {
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => ({}),
        toDataURL: () => `data:image/png;base64,page-${canvases.length + 1}`,
      };
      canvases.push(canvas);
      return canvas;
    },
  });
  return { rendered, destroyed, getPage, getDocument, canvases };
}

afterEach(() => vi.unstubAllGlobals());

describe('PDF 页面图片转换', () => {
  it('固定使用 180 DPI，30 页以内自动逐页渲染并释放 Canvas', async () => {
    const stub = installPdfJs(2);
    const progress: Array<[number, number]> = [];
    const result = await convertPdfToImages(new Uint8Array([1]), undefined, (done, total) => progress.push([done, total]));
    expect(PDF_IMAGE_DPI).toBe(180);
    expect(PDF_AUTO_PAGE_LIMIT).toBe(30);
    expect(result.pageCount).toBe(2);
    expect(result.pages.map((page) => page.pageNumber)).toEqual([1, 2]);
    expect(result.pages.every((page) => page.dataUri.startsWith('data:image/png;base64,'))).toBe(true);
    expect(stub.rendered).toEqual([1, 2]);
    expect(stub.getDocument).toHaveBeenCalledWith(expect.objectContaining({ isEvalSupported: false }));
    expect(progress).toEqual([[0, 2], [1, 2], [2, 2]]);
    expect(stub.canvases.every((canvas) => canvas.width === 0 && canvas.height === 0)).toBe(true);
    expect(stub.destroyed).toHaveBeenCalledOnce();
  });

  it('超过 30 页时要求用户选页，按用户指定页码顺序的升序转换', async () => {
    const stub = installPdfJs(35);
    const select = vi.fn(async (count: number, limit: number) => {
      expect(count).toBe(35);
      expect(limit).toBe(30);
      return '3,1-2';
    });
    const result = await convertPdfToImages(new Uint8Array([1]), select);
    expect(select).toHaveBeenCalledOnce();
    expect(stub.rendered).toEqual([1, 2, 3]);
    expect(result.pages.map((page) => page.pageNumber)).toEqual([1, 2, 3]);
  });

  it('取消选页不渲染任何页面，且释放 PDF 文档', async () => {
    const stub = installPdfJs(31);
    await expect(convertPdfToImages(new Uint8Array([1]), async () => null)).rejects.toThrow('已取消');
    expect(stub.rendered).toEqual([]);
    expect(stub.destroyed).toHaveBeenCalledOnce();
  });

  it('历史附件的模型输入只包含页面图片，不包含原始 PDF 文件', () => {
    const parts = attachmentsToModelParts([{
      kind: 'pdf-images', label: 'match.pdf', originalDataUri: 'data:application/pdf;base64,PDF',
      pages: [{ pageNumber: 2, dataUri: 'data:image/png;base64,IMAGE' }],
    }]);
    expect(parts).toEqual([{ type: 'image', uri: 'data:image/png;base64,IMAGE', mimeType: 'image/png', label: 'match.pdf 第 2 页' }]);
    expect(parts.some((part) => part.type === 'file')).toBe(false);
  });

  it('页码范围校验，拒绝越界、反向和非法格式', () => {
    expect(parsePdfPageRange('1-3, 5,7-8', 8)).toEqual([1, 2, 3, 5, 7, 8]);
    expect(() => parsePdfPageRange('0-2', 8)).toThrow();
    expect(() => parsePdfPageRange('4-2', 8)).toThrow();
    expect(() => parsePdfPageRange('1,x', 8)).toThrow();
    expect(() => parsePdfPageRange('9', 8)).toThrow();
  });
});
