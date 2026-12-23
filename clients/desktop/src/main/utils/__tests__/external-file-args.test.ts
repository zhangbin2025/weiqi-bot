import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractExternalFileFromArgs } from '../external-file-args';

describe('extractExternalFileFromArgs', () => {
  let directory = '';

  afterEach(() => {
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
    directory = '';
  });

  it('skips switches and directories, then returns the first existing file', () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'weiqi-open-'));
    const appDirectory = path.join(directory, 'resources');
    const pdfPath = path.join(directory, 'study notes.pdf');
    fs.mkdirSync(appDirectory);
    fs.writeFileSync(pdfPath, 'pdf');

    expect(extractExternalFileFromArgs([
      'C:\\Program Files\\WeiqiBot\\WeiqiBot.exe',
      '--some-electron-switch',
      appDirectory,
      path.join(directory, 'missing.pdf'),
      pdfPath,
    ])).toBe(pdfPath);
  });

  it('returns null when no existing file argument is supplied', () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'weiqi-open-'));
    expect(extractExternalFileFromArgs(['C:\\Program Files\\WeiqiBot\\WeiqiBot.exe', '--no-sandbox', directory, path.join(directory, 'missing.sgf')])).toBeNull();
  });

  it('supports paths containing spaces', () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'weiqi-open-'));
    const filePath = path.join(directory, 'game record.sgf');
    fs.writeFileSync(filePath, '(;GM[1])');
    expect(extractExternalFileFromArgs(['C:\\Program Files\\WeiqiBot\\WeiqiBot.exe', filePath])).toBe(filePath);
  });
});
