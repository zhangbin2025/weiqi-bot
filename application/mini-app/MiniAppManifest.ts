import type { MiniAppManifest } from './MiniAppTypes';

const ID_RE = /^[a-z][a-z0-9-]{1,47}$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/;

export function validateMiniAppManifest(value: unknown): MiniAppManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('小程序清单必须是对象');
  }
  const input = value as Record<string, unknown>;
  if (typeof input['id'] !== 'string' || !ID_RE.test(input['id'])) {
    throw new Error('小程序 id 必须为 2~48 位小写字母、数字或连字符，且以字母开头');
  }
  if (typeof input['name'] !== 'string' || !input['name'].trim() || input['name'].length > 40) {
    throw new Error('小程序名称不能为空且不能超过 40 个字符');
  }
  if (typeof input['description'] !== 'string' || input['description'].length > 160) {
    throw new Error('小程序描述不能超过 160 个字符');
  }
  if (typeof input['version'] !== 'string' || !VERSION_RE.test(input['version'])) {
    throw new Error('小程序 version 必须符合 x.y.z 格式');
  }
  if (input['entry'] !== 'index.html') {
    throw new Error('V1 只支持 index.html 作为入口');
  }
  let fileInput: MiniAppManifest['fileInput'];
  if (input['fileInput'] !== undefined) {
    const declaration = input['fileInput'];
    const formats = declaration && typeof declaration === 'object' && !Array.isArray(declaration)
      ? (declaration as Record<string, unknown>)['formats'] : undefined;
    if (!Array.isArray(formats) || formats.length === 0
      || formats.some((format) => !['pdf', 'image', 'text', '*'].includes(String(format)))
      || new Set(formats).size !== formats.length) {
      throw new Error('小程序 fileInput.formats 必须是 pdf、image、text 或 * 中不重复的非空数组');
    }
    fileInput = { formats: formats as Array<'pdf' | 'image' | 'text' | '*'> };
  }
  return {
    id: input['id'],
    name: input['name'].trim(),
    description: input['description'].trim(),
    version: input['version'],
    entry: 'index.html',
    ...(typeof input['category'] === 'string' && input['category'].trim()
      ? { category: input['category'].trim().slice(0, 24) }
      : {}),
    ...(fileInput ? { fileInput } : {}),
  };
}

export function validateMiniAppHtml(html: unknown): string {
  if (typeof html !== 'string' || !html.trim()) throw new Error('小程序 HTML 不能为空');
  if (html.length > 1_000_000) throw new Error('小程序 HTML 超过 V1 的 1 MB 限制');
  if (/<\s*base\b/i.test(html)) throw new Error('小程序不能修改文档 base URL');
  return html;
}


const MAX_FILE_CHARS = 1_000_000;
const MAX_PROJECT_CHARS = 1_000_000;

/** 只接受工程根目录内的相对文本文件路径。 */
export function validateMiniAppFilePath(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('小程序文件路径不能为空');
  const path = value.trim();
  if (path.startsWith('/') || path.includes('\\') || /[:?#]/.test(path)
    || path.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error('小程序文件路径必须是工程目录内的相对路径');
  }
  if (path === '__proto__' || path === 'constructor' || path === 'prototype') {
    throw new Error('小程序文件路径使用了保留名称');
  }
  if (!/^[A-Za-z0-9._/-]+$/.test(path)) {
    throw new Error('小程序文件路径包含不支持的字符');
  }
  return path;
}

/** 校验并规范化工程文件；V1 只存文本文件，不接收二进制附件。 */
export function validateMiniAppFiles(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('小程序 files 必须是文件路径到文本内容的对象');
  }
  const input = value as Record<string, unknown>;
  const files: Record<string, string> = {};
  let total = 0;
  for (const [rawPath, rawContent] of Object.entries(input)) {
    const path = validateMiniAppFilePath(rawPath);
    if (typeof rawContent !== 'string') throw new Error('小程序文件必须是文本：' + path);
    if (rawContent.length > MAX_FILE_CHARS) throw new Error('小程序文件超过 1 MB：' + path);
    if (path === 'index.html' && /<\s*base\b/i.test(rawContent)) {
      throw new Error('小程序不能修改文档 base URL');
    }
    total += rawContent.length;
    if (total > MAX_PROJECT_CHARS) throw new Error('小程序工程源码总量超过 1 MB');
    files[path] = rawContent;
  }
  if (typeof files['index.html'] !== 'string' || !files['index.html'].trim()) {
    throw new Error('小程序必须包含非空 index.html 入口文件');
  }
  return files;
}
