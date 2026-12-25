/**
 * 赛事草稿预览 HTML 契约测试
 *
 * 第二轮定稿布局：说明头部 → 固定列表头（独立 table）→ 数据行滚动区 → 底部确认按钮。
 * 滚动条只覆盖 .event-draft-scroll 内的数据表，起点在列头下沿；整个 tab 压进一屏。
 */
import { describe, it, expect } from 'vitest';
import { buildDraftPreviewHtml, buildDraftRoundOptions } from '../EventRenderer';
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
  it('整场导入预览默认只显示第一轮，并提供全部轮次筛选', () => {
    const html = buildDraftPreviewHtml(draft({
      rounds: [
        { round: 1, explicitResults: true, pdfScores: {}, matches: [
          { bout: 1, table: 1, p1Id: 1, p1Name: '张三', p1Score: 2, p2Id: 2, p2Name: '李四', p2Score: 0 },
        ] },
        { round: 2, explicitResults: true, pdfScores: {}, matches: [
          { bout: 2, table: 1, p1Id: 2, p1Name: '李四', p1Score: 0, p2Id: 1, p2Name: '张三', p2Score: 2 },
        ] },
      ],
    }));
    expect(html).toContain('共 2 轮');
    expect(html).toContain('aria-label="选择预览轮次"');
    expect(html).not.toContain('第 1 轮（1 场）');
    expect(html).not.toContain('第 2 轮（1 场）');
    expect(html).toContain('第 1 轮 · 1 场对阵');
    expect(html).toContain('event-draft-preview--rounds');
    expect(html).toContain('class="c-black"');
    expect(html).toContain('class="c-white"');
    expect(html).toContain('class="c-result"');
    expect(html).toContain('class="event-draft-round-select"');
    expect(html).not.toContain('<select');
    expect(html).toContain('黑胜');
    expect(html).not.toContain('白胜');
    expect(html).toContain('确认导入全部轮次');
  });


  it('自绘轮次选择器包含每一轮及对应场数', () => {
    expect(buildDraftRoundOptions([
      { round: 1, explicitResults: true, pdfScores: {}, matches: [{ bout: 1, table: 1, p1Id: 1, p1Name: '张三', p1Score: 2, p2Id: 2, p2Name: '李四', p2Score: 0 }] },
      { round: 2, explicitResults: true, pdfScores: {}, matches: [
        { bout: 2, table: 1, p1Id: 2, p1Name: '李四', p1Score: 0, p2Id: 1, p2Name: '张三', p2Score: 2 },
        { bout: 2, table: 2, p1Id: 3, p1Name: '王五', p1Score: 2, p2Id: 4, p2Name: '赵六', p2Score: 0 },
      ] },
    ])).toEqual([
      { value: '1', label: '第 1 轮（1 场）' },
      { value: '2', label: '第 2 轮（2 场）' },
    ]);
  });

  it('选择其他轮次时只渲染该轮对阵，导入按钮仍导入全部轮次', () => {
    const html = buildDraftPreviewHtml(draft({
      rounds: [
        { round: 1, explicitResults: true, pdfScores: {}, matches: [
          { bout: 1, table: 1, p1Id: 1, p1Name: '张三', p1Score: 2, p2Id: 2, p2Name: '李四', p2Score: 0 },
        ] },
        { round: 2, explicitResults: true, pdfScores: {}, matches: [
          { bout: 2, table: 1, p1Id: 2, p1Name: '李四', p1Score: 0, p2Id: 1, p2Name: '张三', p2Score: 2 },
        ] },
      ],
    }), 2);
    expect(html).toContain('第 2 轮 · 1 场对阵');
    expect(html).toContain('李四</td>');
    expect(html).not.toContain('黑胜');
    expect(html).toContain('确认导入全部轮次');
  });

  it('双 table：固定列头表 + 滚动区内的数据表', () => {
    const html = buildDraftPreviewHtml(draft());
    expect(html).toContain('class="event-draft-preview"');
    expect(html).toContain('class="event-draft-table event-draft-table--head"');
    expect(html).toContain('class="event-draft-table event-draft-table--body"');
    expect(html).toContain('class="event-draft-scroll"');
    // 列头表只有 1 行，且列头不在滚动容器内
    const headTableIdx = html.indexOf('event-draft-table--head');
    const scrollIdx = html.indexOf('class="event-draft-scroll"');
    const bodyTableIdx = html.indexOf('event-draft-table--body');
    expect(headTableIdx).toBeLessThan(scrollIdx);
    expect(scrollIdx).toBeLessThan(bodyTableIdx);
    expect(html.indexOf('<thead>')).toBeLessThan(scrollIdx);
    // 数据表在滚动区里，含 2 个数据行，无 thead
    const bodyPart = html.slice(bodyTableIdx);
    expect(bodyPart.match(/<tr>/g)?.length).toBe(2);
    expect(bodyPart).not.toContain('<thead>');
  });

  it('确认按钮在滚动表格之后（底部），且保留 data-action 绑定', () => {
    const html = buildDraftPreviewHtml(draft());
    const bodyEnd = html.indexOf('</table>', html.indexOf('event-draft-table--body'));
    const scrollEnd = html.indexOf('</div>', html.indexOf('class="event-draft-scroll"'));
    const btnIdx = html.indexOf('data-action="confirmDraft"');
    expect(btnIdx).toBeGreaterThan(bodyEnd);
    expect(btnIdx).toBeGreaterThan(scrollEnd);
    expect(html).toContain('class="event-draft-foot"');
    expect(html).toContain('class="event-draft-confirm"');
  });

  it('说明头部在表格之前', () => {
    const html = buildDraftPreviewHtml(draft());
    const headIdx = html.indexOf('class="event-draft-head"');
    const tableIdx = html.indexOf('<table');
    expect(headIdx).toBeLessThan(tableIdx);
    expect(html.indexOf('赛事对阵表预览')).toBeLessThan(tableIdx);
    expect(html.indexOf('共 2 场')).toBeLessThan(tableIdx);
  });

  it('两张表共享同一套列宽类（保证对齐）', () => {
    const html = buildDraftPreviewHtml(draft());
    const headTable = html.slice(html.indexOf('event-draft-table--head'), html.indexOf('class="event-draft-scroll"'));
    const bodyTable = html.slice(html.indexOf('event-draft-table--body'));
    for (const cls of ['c-table', 'c-name', 'c-score', 'num']) {
      expect(headTable).toContain(cls);
      expect(bodyTable).toContain(cls);
    }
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
    expect(html).toContain('>4</td>');
    expect(html).toContain('>2</td>');
    expect(html).toContain('>0</td>');
  });
});
