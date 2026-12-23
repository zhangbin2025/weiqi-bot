import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareLocalFiles, type LocalFileInput } from '../ChatInputPreparer';
import { processPdf } from '../ResourceProcessors';
import { convertPdfToImages } from '../PdfImageConverter';

vi.mock('../ResourceProcessors', () => ({
  processPdf: vi.fn(),
  processImage: vi.fn(),
}));
vi.mock('../PdfImageConverter', () => ({
  convertPdfToImages: vi.fn(),
}));

const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
const pdfFile: LocalFileInput = {
  name: 'scan.pdf',
  type: 'application/pdf',
  arrayBuffer: async () => pdfBytes.slice().buffer,
};

describe('prepareLocalFiles PDF fallback', () => {
  beforeEach(() => vi.resetAllMocks());

  it('文字层为空时自动转换页面图片，仍把 PDF 内容交给模型', async () => {
    vi.mocked(processPdf).mockResolvedValue({
      ok: false,
      observation: 'PDF 没有可提取的文字层',
      detail: '无文字层（1 页）',
    });
    vi.mocked(convertPdfToImages).mockResolvedValue({
      pageCount: 1,
      pages: [{ pageNumber: 1, dataUri: 'data:image/png;base64,c2Nhbg==' }],
    });

    const result = await prepareLocalFiles([pdfFile]);

    expect(convertPdfToImages).toHaveBeenCalledWith(pdfBytes, undefined, expect.any(Function));
    expect(result.attachments).toHaveLength(1);
    expect(result.attachments[0]?.kind).toBe('pdf-images');
    expect(result.notes[0]).toContain('已自动转换为 1 页图片发送给模型');
  });

  it('图片回退也失败时明确报告原因，不伪装成已读取', async () => {
    vi.mocked(processPdf).mockResolvedValue({
      ok: false,
      observation: 'PDF 文字提取失败',
      detail: 'PDF 抽取失败',
    });
    vi.mocked(convertPdfToImages).mockRejectedValue(new Error('PDF 页面渲染失败'));

    const result = await prepareLocalFiles([pdfFile]);

    expect(result.attachments).toHaveLength(0);
    expect(result.notes.join(' ')).toContain('自动转换页面图片失败：PDF 页面渲染失败');
  });
});
