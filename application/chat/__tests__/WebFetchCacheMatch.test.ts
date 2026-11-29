/**
 * web_cache_read mode=match 契约测试（2026-11-29）
 *
 * 背景：微信公众号文章把整页压成单行，grep 命中就回 22063 字符整行，
 * 找 5 张对阵图要 grep + slice 几十次。match 对全文 global 匹配、只回捕获组子串，
 * 一次拿 URL 清单。语义对齐宿主 regex.extract，数值口径沿用既有 BUDGET（无新常数）。
 */
import { describe, it, expect } from 'vitest';
import { CONTEXT_LIMITS } from '../ConversationPrompt';
import {
  WEB_CACHE_READ_TOOL,
  executeWebCacheRead, createMemoryWebFetchCache,
  type WebFetchCache,
} from '../WebFetchCache';

const URL_ = 'https://mp.weixin.qq.com/s/article';
const BUDGET = CONTEXT_LIMITS.maxCharsPerMessage;

function cacheWith(text: string): WebFetchCache {
  const cache = createMemoryWebFetchCache();
  cache.put(URL_, {
    url: URL_, status: 200, statusText: 'OK',
    contentType: 'text/html; charset=utf-8', text, ok: true,
  });
  return cache;
}

/** 模拟微信正文：整页单行、穿插 8 个 data-src（含重复与装饰图） */
function fakeWxHtml(): string {
  const urls = Array.from({ length: 8 }, (_, i) =>
    `https://mmbiz.qpic.cn/sz_mmbiz_jpg/IMG_${i}/640?wx_fmt=jpeg`);
  // 第 6 张重复一次，验证 unique 去重；末两张带 &amp;（gif / 二维码）
  const all = [...urls.slice(0, 5), urls[3], urls[5], urls[6], urls[7]];
  return '<html><body><div id="js_content">'
    + all.map((u, i) => `<img data-src="${u}" data-idx="${i}"/>`).join('')
    + '</div></body></html>';
}

const DATA_SRC = 'data-src="(https://mmbiz\\.qpic\\.cn/[^"]+)"';

describe('工具声明', () => {
  it('mode enum 含 match，group / unique 参数齐备', () => {
    const props = WEB_CACHE_READ_TOOL.parameters as {
      properties: Record<string, unknown>;
    };
    expect((props.properties['mode'] as { enum: string[] }).enum).toContain('match');
    expect(props.properties['group']).toBeDefined();
    expect(props.properties['unique']).toBeDefined();
    expect(WEB_CACHE_READ_TOOL.description).toContain('只回捕获到的子串');
  });
});

describe('web_cache_read：match 核心语义', () => {
  it('对单行压缩 HTML 一次抽出 8 个 URL，只回捕获组子串、不回整行', () => {
    const cache = cacheWith(fakeWxHtml());
    const r = executeWebCacheRead(
      { url: URL_, mode: 'match', pattern: DATA_SRC, group: 1, unique: true }, cache,
    );
    expect(r.ok).toBe(true);
    expect(r.detail).toContain('命中 8 个');
    // 观察里每个 URL 独占一行，且都是纯 URL（不含 img 标签 / 不含 22063 字符整行）
    const body = r.observation.split('\n').filter((l) => l.startsWith('https://mmbiz.qpic.cn/'));
    expect(body).toHaveLength(8);
    for (const line of body) {
      expect(line).toMatch(/^https:\/\/mmbiz\.qpic\.cn\/[^\n]+$/);
      expect(line).not.toContain('<img');
      expect(line).not.toContain('data-src');
    }
    // 整行 HTML 绝不回灌（对比 grep 会命中这唯一一行）
    expect(r.observation).not.toContain('<html>');
    expect(r.observation.length).toBeLessThanOrEqual(BUDGET);
    expect(r.preparatory).toBe(true);
  });

  it('group=0 回整段匹配；group 越界/缺省不抛、回空串', () => {
    const cache = cacheWith(fakeWxHtml());
    const g0 = executeWebCacheRead(
      { url: URL_, mode: 'match', pattern: DATA_SRC, unique: true }, cache,
    );
    expect(g0.ok).toBe(true);
    expect(g0.observation).toContain('data-src="https://mmbiz.qpic.cn/');
    const g9 = executeWebCacheRead(
      { url: URL_, mode: 'match', pattern: DATA_SRC, group: 9 }, cache,
    );
    expect(g9.ok).toBe(true);
    expect(g9.detail).toContain('命中 9 个'); // 不去重时 9 个 img（含重复）
  });

  it('unique=false 保留重复，count 只回数量不回内容', () => {
    const cache = cacheWith(fakeWxHtml());
    const dup = executeWebCacheRead(
      { url: URL_, mode: 'match', pattern: DATA_SRC, group: 1 }, cache,
    );
    expect(dup.detail).toContain('命中 9 个');
    const c = executeWebCacheRead(
      { url: URL_, mode: 'match', pattern: DATA_SRC, group: 1, unique: true, count: true }, cache,
    );
    expect(c.ok).toBe(true);
    expect(c.observation).toContain('共 8 个捕获组结果');
    expect(c.observation).not.toContain('https://mmbiz.qpic.cn/');
  });

  it('skip / limit 翻页，续读指针精确', () => {
    const cache = cacheWith(fakeWxHtml());
    const p1 = executeWebCacheRead(
      { url: URL_, mode: 'match', pattern: DATA_SRC, group: 1, unique: true, limit: 3 }, cache,
    );
    expect(p1.ok).toBe(true);
    expect(p1.observation).toContain('请把 skip 设为 3 继续读');
    const p2 = executeWebCacheRead(
      { url: URL_, mode: 'match', pattern: DATA_SRC, group: 1, unique: true, skip: 3 }, cache,
    );
    expect(p2.ok).toBe(true);
    expect(p2.observation).toContain('已到末尾');
    // 两页 URL 不重叠且合起来 8 个
    const pick = (o: string) => o.split('\n').filter((l) => l.startsWith('https://mmbiz.qpic.cn/'));
    const a = pick(p1.observation);
    const b = pick(p2.observation);
    expect(a).toHaveLength(3);
    expect(b).toHaveLength(5);
    expect(a.some((u) => b.includes(u))).toBe(false);
  });

  it('超长结果按 BUDGET 收口，尾部提示不被二次裁剪切掉', () => {
    // 每条 300 字符，200 条 → 远超单条上限
    const text = Array.from({ length: 200 }, (_, i) => `<a href="https://x/${i}/${'y'.repeat(300)}">`).join('');
    const cache = cacheWith(text);
    const r = executeWebCacheRead(
      { url: URL_, mode: 'match', pattern: 'href="([^"]+)"', group: 1 }, cache,
    );
    expect(r.ok).toBe(true);
    expect(r.observation.length).toBeLessThanOrEqual(BUDGET);
    expect(r.observation).toContain('请把 skip 设为');
    expect(r.observation).toContain('还有');
  });

  it('单条结果本身超预算时明确判失败并指路，不静默丢数据', () => {
    const text = `<a href="https://x/${'y'.repeat(BUDGET * 2)}">`;
    const cache = cacheWith(text);
    const r = executeWebCacheRead(
      { url: URL_, mode: 'match', pattern: 'href="([^"]+)"', group: 1 }, cache,
    );
    expect(r.ok).toBe(false);
    expect(r.observation).toContain('limit 调小');
    expect(r.detail).toContain('放不进单条观察');
  });

  it('零宽匹配不死循环（空匹配按 code point 推进）', () => {
    const cache = cacheWith('abc');
    const r = executeWebCacheRead(
      { url: URL_, mode: 'match', pattern: '(?=b)', group: 0 }, cache,
    );
    expect(r.ok).toBe(true);
    expect(r.detail).toContain('命中 1 个');
  });

  it('参数校验：非法正则 / g,y 标志 / 非法 group / 非法 unique / 缺 pattern', () => {
    const cache = cacheWith('abc');
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ url: URL_, mode: 'match', pattern: '[' }, '不是合法正则'],
      [{ url: URL_, mode: 'match', pattern: 'a', flags: 'g' }, 'flags'],
      [{ url: URL_, mode: 'match', pattern: 'a', group: -1 }, 'group'],
      [{ url: URL_, mode: 'match', pattern: 'a', group: 1.5 }, 'group'],
      [{ url: URL_, mode: 'match', pattern: 'a', unique: 'yes' }, 'unique'],
      [{ url: URL_, mode: 'match', pattern: 'a', skip: -1 }, 'skip'],
      [{ url: URL_, mode: 'match' }, 'pattern'],
    ];
    for (const [args, keyword] of cases) {
      const r = executeWebCacheRead(args, cache);
      expect(r.ok, JSON.stringify(args)).toBe(false);
      expect(r.observation, JSON.stringify(args)).toContain(keyword);
    }
  });

  it('所有 mode 都标 preparatory，match 不消耗自主决策轮数', () => {
    const cache = cacheWith('abc');
    for (const mode of ['info', 'slice', 'grep', 'match']) {
      const args: Record<string, unknown> = { url: URL_, mode };
      if (mode === 'grep' || mode === 'match') args['pattern'] = 'a';
      expect(executeWebCacheRead(args, cache).preparatory).toBe(true);
    }
  });
});
