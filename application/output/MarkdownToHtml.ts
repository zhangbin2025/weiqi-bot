/** 独立的确定性格式转换能力：Markdown -> A4 打印 HTML。 */
function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function markdownBody(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let inList = false;
  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    const item = /^\s*[-*+]\s+(.+)$/.exec(line);
    if (item) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push(`<li>${escapeHtml(item[1] ?? '')}</li>`);
      continue;
    }
    if (inList) { out.push('</ul>'); inList = false; }
    if (!line.trim()) continue;
    if (heading) {
      const level = heading[1]?.length ?? 1;
      out.push(`<h${level}>${escapeHtml(heading[2] ?? '')}</h${level}>`);
    } else {
      out.push(`<p>${escapeHtml(line)}</p>`);
    }
  }
  if (inList) out.push('</ul>');
  return out.join('\n');
}

export function createPrintableHtml(title: string, content: string, sourceFormat: 'markdown'): string {
  const body = sourceFormat === 'markdown' ? markdownBody(content) : `<pre>${escapeHtml(content)}</pre>`;
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>
@page{size:A4;margin:20mm 18mm 20mm 18mm}
*{box-sizing:border-box}html{font-family:"Noto Sans CJK SC","Microsoft YaHei",Arial,sans-serif;color:#222}
body{margin:0;font-size:11pt;line-height:1.65;overflow-wrap:anywhere}
h1{font-size:22pt;line-height:1.3;margin:0 0 16pt;page-break-after:avoid;break-after:avoid}
h2{font-size:16pt;margin:20pt 0 9pt;page-break-after:avoid;break-after:avoid}
h3,h4,h5,h6{page-break-after:avoid;break-after:avoid}
p{margin:0 0 8pt;orphans:3;widows:3}ul,ol{padding-left:22pt}li{margin:0 0 4pt;break-inside:avoid}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font:10pt/1.5 monospace}
img,table,blockquote{max-width:100%;break-inside:avoid}table{border-collapse:collapse;width:100%;font-size:9.5pt}th,td{border:1px solid #999;padding:5pt;vertical-align:top}
@media screen{body{max-width:210mm;min-height:297mm;margin:24px auto;padding:20mm 18mm;background:#fff;box-shadow:0 2px 18px #0002}}
@media print{html,body{width:auto;min-height:0;margin:0;padding:0;box-shadow:none}a{color:inherit;text-decoration:none}}
</style></head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
}

