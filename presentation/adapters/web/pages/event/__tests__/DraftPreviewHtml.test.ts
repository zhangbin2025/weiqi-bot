/**
 * 赛事草稿预览 HTML 契约测试
 *
 * 锁住 2026-11-29 的 UI 改动：预览从裸文本表格改为有样式的表格 + 内嵌滚动 +
 * 「确认导入」按钮置顶（表格上方，长表格时无需拖到页面底部）。
 */
import { describe, it, expect } from 'vitest';
import { buildDraftPreviewHtml } from '../EventRenderer';
import type { EventDraft } from '../../../../../../services/event/EventDraft';

function draft(overrides: Partial<EventDraft> = {}): EventDraft {
  return {
    title: '测试杯',
    groupName: '默认组',
    round: 2,
    matches: [
      { bout: 2, table: 1, p1Id: 1, p1Name: '张三', p1Score: 0, p2Id: 2, p2Name: '李四', p2Score: 0 },
      { bout: 2, table: 2, p1Id: 3, p1Name: '王五', p1Score: 0, p2Id: 0, p2Name: '', p2Score: 0 },
    ],
    pdfScores: { '张三': 4, '李四': 2, '王五': 2 },
    ...overrides,
  };
}

describe('buildDraftPreviewHtml', () => {
  it('生成 table 结构与滚动容器', () => {
    const html = buildDraftPreviewHtml(draft());
    expect(html).toContain('class="event-draft-preview"');
    expect(html).toContain('class="event-draft-scroll"');
    expect(html).toContain('<table class="event-draft-table">');
    expect(html).toContain('<thead>');
    expect(html).toContain('<tbody>');
    // 两场比赛 → 两行
    expect(html.match(/<tr>/g)?.length).toBe(3); // 1 表头 + 2 数据
  });

  it('确认按钮在表格之前（长表格时始终可见），且保留 data-action 绑定', () => {
    const html = buildDraftPreviewHtml(draft());
    const btnIdx = html.indexOf('data-action="confirmDraft"');
    const tableIdx = html.indexOf('<table');
    expect(btnIdx).toBeGreaterThan(-1);
    expect(tableIdx).toBeGreaterThan(-1);
    expect(btnIdx).toBeLessThan(tableIdx);
    expect(html).toContain('class="event-draft-confirm"');
  });

  it('头部放在 head 区，说明文字不进滚动区', () => {
    const html = buildDraftPreviewHtml(draft());
    const headIdx = html.indexOf('class="event-draft-head"');
    const scrollIdx = html.indexOf('class="event-draft-scroll"');
    expect(html.indexOf('赛事对阵表预览')).toBeLessThan(scrollIdx);
    expect(html.indexOf('共 2 场')).toBeLessThan(scrollIdx);
    expect(headIdx).toBeLessThan(scrollIdx);
  });

  it('姓名/标题做 HTML 转义，防止注入', () => {
    const html = buildDraftPreviewHtml(draft({
      title: '<script>alert(1)</script>',
      matches: [
        { bout: 2, table: 1, p1Id: 1, p1Name: '<b>黑</b>', p1Score: 0, p2Id: 2, p2Name: 'A&B', p2Score: 0 },
      ],
      pdfScores: { '<b>黑</b>': 2, 'A&B': 0 },
    }));
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;b&gt;黑&lt;/b&gt;');
    expect(html).toContain('A&amp;B');
  });

  it('轮空显示「轮空」且白方积分为 0，积分取 pdfScores', () => {
    const html = buildDraftPreviewHtml(draft());
    expect(html).toContain('轮空');
    // 张三 4 / 李四 2 / 王五 2 / 轮空 0
    expect(html).toContain('>4</td>');
    expect(html).toContain('>2</td>');
    expect(html).toContain('>0</td>');
  });

  it('数字列使用 .num 类名（对齐样式钩子）', () => {
    const html = buildDraftPreviewHtml(draft());
    expect(html).toContain('class="num"');
  });
});
