/**
 * 文件桥接处理器
 *
 * 支持普通交互式保存、P2P 自动保存到 Download/weiqi，以及打开已保存的具体文件。
 */

import { app, BrowserWindow, dialog, shell } from 'electron';
import * as fs from 'fs';
import * as path from 'path';

export class FileHandler {
  readonly prefix = 'file:';

  constructor(private window: BrowserWindow) {}

  handle(message: string): string | Promise<string> {
    const parts = message.split(':');
    if (parts.length < 3) return JSON.stringify({ error: 'Invalid format' });
    const action = parts[1];
    const jsonStr = parts.slice(2).join(':');

    switch (action) {
      case 'save': return this.handleSave(jsonStr);
      case 'save-download': return this.handleSaveToDownloads(jsonStr);
      case 'open-download': return this.handleOpenDownload(jsonStr);
      default: return JSON.stringify({ error: `Unknown action: ${action}` });
    }
  }

  private safeFilename(value: unknown): string {
    if (typeof value !== 'string') throw new Error('文件名无效');
    const filename = path.basename(value.trim()).replace(/[\\/:*?"<>|]/g, '_').replace(/[\u0000-\u001f]/g, '_').replace(/^\.+/, '').slice(0, 120);
    if (!filename) throw new Error('文件名无效');
    return filename;
  }

  private downloadsDirectory(): string {
    const directory = path.join(app.getPath('downloads'), 'weiqi');
    fs.mkdirSync(directory, { recursive: true });
    return directory;
  }

  private uniquePath(directory: string, filename: string): string {
    const extension = path.extname(filename);
    const stem = path.basename(filename, extension);
    let candidate = path.join(directory, filename);
    let suffix = 1;
    while (fs.existsSync(candidate)) {
      candidate = path.join(directory, `${stem} (${suffix++})${extension}`);
    }
    return candidate;
  }

  private handleSaveToDownloads(jsonStr: string): string {
    try {
      const json = JSON.parse(jsonStr) as { filename?: unknown; content?: unknown };
      if (typeof json.content !== 'string') throw new Error('文件内容无效');
      const filename = this.safeFilename(json.filename);
      const filePath = this.uniquePath(this.downloadsDirectory(), filename);
      fs.writeFileSync(filePath, Buffer.from(json.content, 'base64'));
      return JSON.stringify({ success: true, path: filePath });
    } catch (error) {
      return JSON.stringify({ success: false, error: error instanceof Error ? error.message : '文件保存失败' });
    }
  }

  private async handleOpenDownload(jsonStr: string): Promise<string> {
    try {
      const json = JSON.parse(jsonStr) as { filename?: unknown };
      const filename = this.safeFilename(json.filename);
      const directory = this.downloadsDirectory();
      const filePath = path.resolve(directory, filename);
      if (path.dirname(filePath) !== path.resolve(directory) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        throw new Error('下载目录中找不到该文件');
      }
      const error = await shell.openPath(filePath);
      if (error) throw new Error(error);
      return JSON.stringify({ success: true, path: filePath });
    } catch (error) {
      return JSON.stringify({ success: false, error: error instanceof Error ? error.message : '打开文件失败' });
    }
  }

  private handleSave(jsonStr: string): string {
    try {
      const json = JSON.parse(jsonStr);
      const filename = this.safeFilename(json.filename);
      const content = json.content;
      if (typeof content !== 'string') throw new Error('文件内容无效');
      const filePath = dialog.showSaveDialogSync(this.window, {
        title: '保存文件',
        defaultPath: filename,
        filters: [{ name: 'All Files', extensions: ['*'] }],
      });
      if (!filePath) return JSON.stringify({ success: false, error: 'User cancelled' });
      fs.writeFileSync(filePath, Buffer.from(content, 'base64'));
      return JSON.stringify({ success: true, path: filePath });
    } catch (error) {
      return JSON.stringify({ success: false, error: error instanceof Error ? error.message : '文件保存失败' });
    }
  }
}
