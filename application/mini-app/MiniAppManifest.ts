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
  return {
    id: input['id'],
    name: input['name'].trim(),
    description: input['description'].trim(),
    version: input['version'],
    entry: 'index.html',
    ...(typeof input['category'] === 'string' && input['category'].trim()
      ? { category: input['category'].trim().slice(0, 24) }
      : {}),
  };
}

export function validateMiniAppHtml(html: unknown): string {
  if (typeof html !== 'string' || !html.trim()) throw new Error('小程序 HTML 不能为空');
  if (html.length > 1_000_000) throw new Error('小程序 HTML 超过 V1 的 1 MB 限制');
  if (/<\s*base\b/i.test(html)) throw new Error('小程序不能修改文档 base URL');
  return html;
}
