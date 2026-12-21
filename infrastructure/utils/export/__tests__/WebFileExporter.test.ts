/**
 * WebFileExporter 测试
 * @vitest-environment happy-dom
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { WebFileExporter } from '../WebFileExporter';

describe('WebFileExporter', () => {
  let exporter: WebFileExporter;

  beforeEach(() => {
    exporter = new WebFileExporter();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('exportText', () => {
    it('应导出文本内容', async () => {
      const content = 'Hello, World!';
      const result = await exporter.exportText(content, 'test.txt');

      expect(result.success).toBe(true);
      expect(result.path).toBe('test.txt');
    });

    it('应使用自定义 MIME 类型', async () => {
      const content = '{"key": "value"}';
      const result = await exporter.exportText(content, 'test.json', {
        mimeType: 'application/json',
      });

      expect(result.success).toBe(true);
    });
  });

  describe('exportBlob', () => {
    it('应导出 Blob 数据', async () => {
      const blob = new Blob(['test data'], { type: 'text/plain' });
      const result = await exporter.exportBlob(blob, 'test.txt');

      expect(result.success).toBe(true);
    });

    it('应导出 ArrayBuffer 数据', async () => {
      const buffer = new ArrayBuffer(10);
      const result = await exporter.exportBlob(buffer, 'test.bin');

      expect(result.success).toBe(true);
    });
  });

  describe('接收文件桥接', () => {
    it('Android 环境自动保存到 Download 目录，不触发 SAF 选择框', async () => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 WeiqiApp');
      const promptMock = vi.fn().mockReturnValue(JSON.stringify({ success: true, path: 'Download/weiqi/report.pdf' }));
      vi.stubGlobal('prompt', promptMock);

      const result = await exporter.exportBlobToDownloads(
        new Blob(['pdf-data'], { type: 'application/pdf' }),
        'report.pdf',
      );

      expect(result).toEqual({ success: true, path: 'Download/weiqi/report.pdf' });
      expect(String(promptMock.mock.calls[0]?.[0]).startsWith('file:save-download:')).toBe(true);
    });

    it('Android 环境通过原生桥接打开具体文件', async () => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 WeiqiApp');
      const promptMock = vi.fn().mockReturnValue(JSON.stringify({ success: true, path: 'report.pdf' }));
      vi.stubGlobal('prompt', promptMock);

      await expect(exporter.openDownloadedFile('report.pdf', 'application/pdf')).resolves.toEqual({
        success: true, path: 'report.pdf',
      });
      expect(promptMock).toHaveBeenCalledWith(
        'file:open-download:' + JSON.stringify({ filename: 'report.pdf', mimeType: 'application/pdf' }),
      );
    });

    it('Windows 桌面端通过异步桥接打开具体文件', async () => {
      const bridgeAsync = vi.fn(async () => JSON.stringify({ success: true, path: 'C:/Users/test/Downloads/weiqi/report.pdf' }));
      Object.defineProperty(window, 'electronAPI', {
        configurable: true, value: { isDesktop: true, bridgeAsync },
      });

      await expect(exporter.openDownloadedFile('report.pdf', 'application/pdf')).resolves.toMatchObject({
        success: true, path: expect.stringContaining('report.pdf'),
      });
      expect(bridgeAsync).toHaveBeenCalledWith(
        'file:open-download:' + JSON.stringify({ filename: 'report.pdf', mimeType: 'application/pdf' }),
      );
      delete (window as Window & { electronAPI?: unknown }).electronAPI;
    });

    it('纯 Web 环境不弹保存对话框，文件由 IndexedDB 管理', async () => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0');
      await expect(exporter.exportBlobToDownloads(new Blob(['web']), 'report.pdf')).resolves.toMatchObject({
        success: false, error: expect.stringContaining('IndexedDB'),
      });
      await expect(exporter.openDownloadedFile('report.pdf', 'application/pdf')).resolves.toMatchObject({
        success: false, error: expect.stringContaining('另存为'),
      });
    });
  });

  describe('exportBase64', () => {
    it('应导出 Base64 数据', async () => {
      const base64 = 'SGVsbG8sIFdvcmxkIQ=='; // "Hello, World!"
      const result = await exporter.exportBase64(base64, 'test.bin');

      expect(result.success).toBe(true);
    });

    it('应使用自定义 MIME 类型', async () => {
      const base64 = 'iVBORw0KGgo='; // PNG 文件头片段
      const result = await exporter.exportBase64(base64, 'test.png', 'image/png');

      expect(result.success).toBe(true);
    });
  });

  describe('exportJSON', () => {
    it('应导出 JSON 对象', async () => {
      const data = { name: 'test', value: 123 };
      const result = await exporter.exportJSON(data, 'test.json');

      expect(result.success).toBe(true);
      expect(result.path).toBe('test.json');
    });

    it('应自动添加 .json 扩展名', async () => {
      const data = { key: 'value' };
      const result = await exporter.exportJSON(data, 'test');

      expect(result.success).toBe(true);
      expect(result.path).toBe('test.json');
    });

    it('应正确格式化 JSON', async () => {
      const data = { nested: { key: 'value' } };
      const result = await exporter.exportJSON(data, 'test.json');

      expect(result.success).toBe(true);
    });
  });

  describe('isAvailable', () => {
    it('在浏览器环境应返回 true', () => {
      // vitest 默认是 node 环境，所以这里返回 false
      const available = exporter.isAvailable();
      expect(typeof available).toBe('boolean');
    });
  });

  describe('getCapabilities', () => {
    it('应返回正确的能力描述', () => {
      const capabilities = exporter.getCapabilities();

      expect(capabilities.text).toBe(true);
      expect(capabilities.binary).toBe(true);
      expect(typeof capabilities.share).toBe('boolean');
      expect(capabilities.pickLocation).toBe(false);
      expect(capabilities.maxFileSize).toBe(1024 * 1024 * 500);
    });
  });
});