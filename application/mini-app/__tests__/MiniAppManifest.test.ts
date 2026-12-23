import { describe, expect, it } from 'vitest';
import { validateMiniAppHtml, validateMiniAppManifest } from '../MiniAppManifest';

describe('Mini App manifest', () => {
  it('接受 V1 单 HTML 清单', () => {
    expect(validateMiniAppManifest({
      id: 'go-qa',
      name: '围棋问答',
      description: '围棋知识问答',
      version: '1.0.0',
      entry: 'index.html',
    }).id).toBe('go-qa');
  });

  it('保留可选分类标签', () => {
    expect(validateMiniAppManifest({
      id: 'go-qa', name: '围棋问答', description: '', version: '1.0.0',
      entry: 'index.html', category: '围棋',
    }).category).toBe('围棋');
  });

  it('接受并规范化文件输入能力声明', () => {
    expect(validateMiniAppManifest({
      id: 'go-qa', name: '围棋问答', description: '', version: '1.0.0',
      entry: 'index.html', fileInput: { formats: ['pdf', 'image', 'text'] },
    }).fileInput).toEqual({ formats: ['pdf', 'image', 'text'] });
  });

  it('接受任意文件通配符声明', () => {
    expect(validateMiniAppManifest({
      id: 'go-qa', name: '围棋问答', description: '', version: '1.0.0',
      entry: 'index.html', fileInput: { formats: ['*'] },
    }).fileInput).toEqual({ formats: ['*'] });
  });

  it('拒绝不支持或重复的文件输入格式', () => {
    const base = { id: 'go-qa', name: '围棋问答', description: '', version: '1.0.0', entry: 'index.html' };
    expect(() => validateMiniAppManifest({ ...base, fileInput: { formats: ['pdf', 'exe'] } })).toThrow('fileInput');
    expect(() => validateMiniAppManifest({ ...base, fileInput: { formats: ['pdf', 'pdf'] } })).toThrow('fileInput');
  });

  it('拒绝不合法 id、版本和多文件入口', () => {
    const base = { id: 'go-qa', name: '围棋问答', description: '', version: '1.0.0', entry: 'index.html' };
    expect(() => validateMiniAppManifest({ ...base, id: '../escape' })).toThrow('id');
    expect(() => validateMiniAppManifest({ ...base, version: 'latest' })).toThrow('version');
    expect(() => validateMiniAppManifest({ ...base, entry: 'src/main.ts' })).toThrow('index.html');
  });

  it('限制 HTML 大小并拒绝空内容', () => {
    expect(() => validateMiniAppHtml(' ')).toThrow('不能为空');
    expect(() => validateMiniAppHtml('x'.repeat(1_000_001))).toThrow('1 MB');
  });
});
