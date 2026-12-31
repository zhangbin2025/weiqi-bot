import { describe, expect, it, vi, beforeEach } from 'vitest';
import { exportSelectedPdfPages } from '../MiniAppPdfExport';
import { loadPdfJs } from '../../chat/PdfJsLoader';

vi.mock('../../chat/PdfJsLoader', () => ({ loadPdfJs: vi.fn() }));

function fakePage(width: number, height: number) {
  return {
    getViewport: ({ scale }: { scale: number }) => ({ width: width * scale, height: height * scale }),
    render: vi.fn(async () => {}),
  };
}

describe('MiniAppPdfExport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as unknown as { document?: unknown }).document = {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          fillStyle: '',
          fillRect: vi.fn(),
        }),
        toBlob: (callback: (blob: Blob | null) => void) => callback(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' })),
      }),
    };
  });

  it('按选中的页码生成新的 PDF 文件并按原顺序排列', async () => {
    const pages = [fakePage(612, 792), fakePage(612, 792), fakePage(612, 792), fakePage(612, 792)];
    const destroy = vi.fn(async () => {});
    vi.mocked(loadPdfJs).mockResolvedValue({
      GlobalWorkerOptions: { workerSrc: '' },
      getDocument: () => ({ promise: Promise.resolve({ numPages: 4, getPage: async (p: number) => pages[p - 1], destroy }) }),
    });
    const exportBlob = vi.fn(async () => ({ success: true }));
    const file = new File([new Uint8Array([1, 2, 3])], '练习.pdf', { type: 'application/pdf' });
    const result = await exportSelectedPdfPages({ file, pages: [4, 1, 3], open: true }, {
      exportBlob,
      openDownloadedFile: vi.fn(async () => ({ success: true })),
    });
    expect(result.pages).toEqual([1, 3, 4]);
    expect(result.name).toBe('练习-打印版.pdf');
    expect(result.mimeType).toBe('application/pdf');
    expect(exportBlob).toHaveBeenCalledTimes(1);
    const blob = exportBlob.mock.calls[0]?.[0] as Blob;
    const text = new TextDecoder('latin1').decode(new Uint8Array(await blob.arrayBuffer()));
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('/Count 3');
    expect(text).toContain('%%EOF');
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('拒绝越界页码', async () => {
    vi.mocked(loadPdfJs).mockResolvedValue({
      GlobalWorkerOptions: { workerSrc: '' },
      getDocument: () => ({ promise: Promise.resolve({ numPages: 2, getPage: fakePage, destroy: async () => {} }) }),
    });
    const file = new File([new Uint8Array([1])], 'a.pdf', { type: 'application/pdf' });
    await expect(exportSelectedPdfPages({ file, pages: [3] }, { exportBlob: vi.fn(async () => ({ success: true })) }))
      .rejects.toThrow('页码必须在 1-2 之间');
  });
});
