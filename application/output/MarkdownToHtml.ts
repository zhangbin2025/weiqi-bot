import { marked, Renderer } from 'marked';

/**
 * Deterministically render Markdown as a self-contained A4 HTML document.
 * GFM is enabled so tables, task lists, strikethrough and autolinks are parsed
 * by a real Markdown parser instead of a partial line-based implementation.
 */
function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function renderMarkdown(markdown: string): string {
  const renderer = new Renderer();
  // Markdown files are untrusted input. Preserve Markdown syntax but render raw
  // HTML blocks/tags as text rather than allowing embedded scripts or markup.
  renderer.html = ({ text }) => escapeHtml(text);
  return marked.parse(markdown.replace(/\r\n?/g, '\n'), {
    gfm: true,
    breaks: false,
    async: false,
    renderer,
  }) as string;
}

export function createPrintableHtml(title: string, content: string, sourceFormat: 'markdown'): string {
  const body = sourceFormat === 'markdown' ? renderMarkdown(content) : `<pre>${escapeHtml(content)}</pre>`;
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>
@page{size:A4;margin:20mm 18mm 20mm 18mm}
*{box-sizing:border-box}html{font-family:"Noto Sans CJK SC","Microsoft YaHei",Arial,sans-serif;color:#222}
body{margin:0;font-size:11pt;line-height:1.65;overflow-wrap:anywhere}
h1{font-size:22pt;line-height:1.3;margin:0 0 16pt;page-break-after:avoid;break-after:avoid}
h2{font-size:16pt;margin:20pt 0 9pt;page-break-after:avoid;break-after:avoid}
h3{font-size:13pt;margin:16pt 0 7pt;page-break-after:avoid;break-after:avoid}
h4,h5,h6{page-break-after:avoid;break-after:avoid}
p{margin:0 0 8pt;orphans:3;widows:3}ul,ol{padding-left:22pt}li{margin:0 0 4pt}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font:9.5pt/1.5 ui-monospace,monospace;background:#f5f5f5;padding:8pt;border-radius:3pt;break-inside:avoid}
code{font-family:ui-monospace,Consolas,monospace;font-size:.92em;background:#f3f3f3;padding:1pt 3pt;border-radius:2pt}pre code{background:transparent;padding:0}
blockquote{margin:10pt 0;padding:2pt 12pt;border-left:3pt solid #bbb;color:#555}
img{max-width:100%;height:auto}table{border-collapse:collapse;width:100%;max-width:100%;margin:10pt 0 14pt;font-size:9.5pt;table-layout:auto}
thead{display:table-header-group}tfoot{display:table-footer-group}tr{break-inside:avoid;page-break-inside:avoid}
th,td{border:1px solid #999;padding:5pt 6pt;vertical-align:top;overflow-wrap:anywhere}th{background:#eee;font-weight:700}hr{border:0;border-top:1px solid #bbb;margin:16pt 0}
a{color:#245a91;text-decoration:underline;overflow-wrap:anywhere}
@media screen{body{max-width:210mm;min-height:297mm;margin:24px auto;padding:20mm 18mm;background:#fff;box-shadow:0 2px 18px #0002}}
@media print{html,body{width:auto;min-height:0;margin:0;padding:0;box-shadow:none}a{color:inherit;text-decoration:none}}
</style></head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
}
