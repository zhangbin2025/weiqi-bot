/** 把轻量多文件工程组装成 srcdoc；只解析本地 CSS / 经典 JS 引用，不执行外部资源。 */
export function buildMiniAppDocument(files: Record<string, string>): string {
  let html = files['index.html'];
  if (typeof html !== 'string' || !html.trim()) throw new Error('小程序缺少 index.html 入口文件');
  if (/<script\b[^>]*\btype\s*=\s*(["'])module\1/i.test(html)) {
    throw new Error('暂不支持 ES Module；请使用普通 JavaScript 文件');
  }

  html = html.replace(
    /<link\b([^>]*?)\bhref\s*=\s*(["'])(.*?)\2([^>]*)>/gi,
    (tag, before: string, _quote: string, reference: string, after: string) => {
      const attributes = before + after;
      if (!/\brel\s*=\s*(["'])stylesheet\1/i.test(attributes)) return tag;
      const path = resolveReference(reference);
      const css = files[path];
      if (css === undefined) throw new Error('小程序样式文件不存在：' + path);
      return '<style>\n' + css.replace(/<\/style/gi, '<\\/style') + '\n</style>';
    },
  );

  html = html.replace(
    /<script\b([^>]*?)\bsrc\s*=\s*(["'])(.*?)\2([^>]*)>([\s\S]*?)<\/script\s*>/gi,
    (_tag, before: string, _quote: string, reference: string, after: string) => {
      const attributes = before + after;
      if (/\btype\s*=\s*(["'])module\1/i.test(attributes)) {
        throw new Error('暂不支持 ES Module；请使用普通 JavaScript 文件');
      }
      const path = resolveReference(reference);
      const script = files[path];
      if (script === undefined) throw new Error('小程序脚本文件不存在：' + path);
      const safeScript = script.replace(/<\/script/gi, '<\\/script');
      return '<script' + attributes + '>\n' + safeScript + '\n</script>';
    },
  );

  return html;
}

function resolveReference(reference: string): string {
  const value = reference.trim();
  if (!value || value.startsWith('/') || value.includes('\\')
    || /[:?#]/.test(value) || value.startsWith('//')) {
    throw new Error('小程序只能引用工程目录内的相对文件：' + value);
  }
  const parts: string[] = [];
  for (const part of value.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') throw new Error('小程序资源路径不能越出工程目录：' + value);
    parts.push(part);
  }
  if (!parts.length) throw new Error('小程序资源路径不能为空');
  return parts.join('/');
}
