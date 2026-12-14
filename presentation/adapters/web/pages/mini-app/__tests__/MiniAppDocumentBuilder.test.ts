import { describe, expect, it } from 'vitest';
import { buildMiniAppDocument } from '../MiniAppDocumentBuilder';

describe('MiniAppDocumentBuilder', () => {
  it('把工程内 CSS 和经典 JavaScript 引用内联到入口文档', () => {
    const html = buildMiniAppDocument({
      'index.html': '<html><head><link rel="stylesheet" href="./styles/app.css"></head><body><script src="scripts/app.js"></script></body></html>',
      'styles/app.css': 'body { color: red; }',
      'scripts/app.js': 'document.body.dataset.ready = "yes";',
    });
    expect(html).toContain('<style>');
    expect(html).toContain('body { color: red; }');
    expect(html).toMatch(/<script\s*>/);
    expect(html).toContain('document.body.dataset.ready');
    expect(html).not.toContain('src="scripts/app.js"');
  });

  it('拒绝站外资源、路径越界、缺失文件和 ES Module', () => {
    expect(() => buildMiniAppDocument({
      'index.html': '<link rel="stylesheet" href="https://evil.example/app.css">',
    })).toThrow('相对文件');
    expect(() => buildMiniAppDocument({
      'index.html': '<script src="../outside.js"></script>',
    })).toThrow('不能越出');
    expect(() => buildMiniAppDocument({
      'index.html': '<script src="scripts/missing.js"></script>',
    })).toThrow('脚本文件不存在');
    expect(() => buildMiniAppDocument({
      'index.html': '<script type="module" src="scripts/app.js"></script>',
      'scripts/app.js': 'export {};',
    })).toThrow('ES Module');
    expect(() => buildMiniAppDocument({
      'index.html': '<script type="module">import "./app.js";</script>',
    })).toThrow('ES Module');
  });
});
