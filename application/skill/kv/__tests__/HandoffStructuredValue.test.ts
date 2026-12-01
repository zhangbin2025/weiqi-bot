/**
 * 结构化交接域的值契约测试
 *
 * 背景（2026-11-29 用户实测）：赛事导入技能里，模型把草稿对象 JSON.stringify 成
 * 字符串塞进 kv_write 的 value；宿主页面 readRaw 拿到字符串，validateEventDraft
 * 报「草稿必须是一个对象」。
 *
 * 契约：显式声明 structuredValue 的域，其值是结构化对象。模型误传 JSON 字符串时
 * 在写入层规范化回对象；无法解析或解析后不是对象则直接拒绝，绝不静默存字符串。
 * 未声明该标记的域行为逐字不变（字符串仍是合法值）。
 */
import { describe, it, expect } from 'vitest';
import { KvService } from '../KvService';
import { KvDomainRegistry } from '../KvDomains';
import { MemoryKvDriver } from '../KvDrivers';
import { createKvPrimitives } from '../KvPrimitives';
import { KV_TOOL_NAMES } from '../KvTypes';
import type { KvDomainDescriptor } from '../KvTypes';

/** 两个域共用内存驱动形状：一个声明结构化契约，一个不声明（对照组） */
function makeService(): KvService {
  const domains: KvDomainDescriptor[] = [
    {
      name: 'handoffs',
      summary: '结构化交接数据',
      driver: new MemoryKvDriver({ id: 'mem-handoffs' }),
      visibility: 'readable',
      writableBy: 'model',
      physicalPrefix: 'h.',
      sessionScoped: true,
      preparatoryWrites: true,
      structuredValue: true,
      limits: { maxEntries: 100 },
    },
    {
      name: 'prefs',
      summary: '普通偏好域（字符串也是合法值）',
      driver: new MemoryKvDriver({ id: 'mem-prefs' }),
      visibility: 'readable',
      writableBy: 'model',
      physicalPrefix: 'p.',
    },
  ];
  const service = new KvService(new KvDomainRegistry(domains));
  service.setSessionScope('sess-1');
  return service;
}

const draft = {
  title: '测试杯',
  groupName: '默认组',
  round: 1,
  matches: [{ table: 1, p1Name: '张三', p1Score: 2, p2Name: '李四', p2Score: 0 }],
};

/** 从写入回执里取出「宿主页面交接引用」，用它读回（与 EventPage.loadDraft 同一路径） */
function handoffRef(observation: string): string {
  const m = observation.match(/宿主页面交接引用：(\S+)/);
  if (!m) throw new Error('回执里没有交接引用：' + observation);
  return m[1];
}

describe('structuredValue 域的值规范化', () => {
  it('传原生对象：原样存储，readRaw 拿到对象', async () => {
    const s = makeService();
    const w = await s.execute('write', { domain: 'handoffs', key: 'd1', value: draft });
    expect(w.ok).toBe(true);
    expect(w.preparatory).toBe(true); // handoff 分片写入不占自主决策预算
    const raw = await s.readRaw('handoffs', handoffRef(w.observation));
    expect(raw).toEqual(draft);
  });

  it('handoffs 写入失败也不占决策额度，供模型修正后重试', async () => {
    const s = makeService();
    const result = await s.execute('write', { domain: 'handoffs', key: '../bad', value: draft });
    expect(result.ok).toBe(false);
    expect(result.preparatory).toBe(true);
  });

  it('传 JSON 字符串（模型实际踩坑的输入）：规范化成对象', async () => {
    const s = makeService();
    const w = await s.execute('write', {
      domain: 'handoffs', key: 'd1', value: JSON.stringify(draft),
    });
    expect(w.ok).toBe(true);
    const raw = await s.readRaw('handoffs', handoffRef(w.observation));
    expect(raw).toEqual(draft);
  });

  it('传无法解析的字符串：明确拒绝，不落库', async () => {
    const s = makeService();
    const w = await s.execute('write', {
      domain: 'handoffs', key: 'd1', value: '这不是 JSON',
    });
    expect(w.ok).toBe(false);
    expect(w.detail).toBe('值不是结构化对象');
    // 拒绝写入后，任何合法引用都读不到值
    expect(await s.readRaw('handoffs', 'sess-1.d1')).toBeNull();
  });

  it('字符串解析后不是对象（如数组/数字）：同样拒绝', async () => {
    const s = makeService();
    for (const bad of ['[1,2,3]', '"只是个字符串"', '42', 'null']) {
      const w = await s.execute('write', { domain: 'handoffs', key: 'd1', value: bad });
      expect(w.ok).toBe(false);
      expect(w.detail).toBe('值不是结构化对象');
    }
  });

  it('未声明 structuredValue 的域：字符串仍是合法值，行为不变', async () => {
    const s = makeService();
    const w = await s.execute('write', { domain: 'prefs', key: 'k', value: '普通字符串' });
    expect(w.ok).toBe(true);
    expect(await s.readRaw('prefs', 'k')).toBe('普通字符串');
  });

  it('写入按当前会话作用域隔离：不同 scope 的同名 key 落到不同物理键', async () => {
    const s = makeService();
    const w1 = await s.execute('write', { domain: 'handoffs', key: 'd1', value: draft });
    expect(w1.ok).toBe(true);
    const ref1 = handoffRef(w1.observation);
    expect(ref1.startsWith('sess-1.')).toBe(true);

    s.setSessionScope('sess-2');
    const w2 = await s.execute('write', {
      domain: 'handoffs', key: 'd1', value: { ...draft, title: '另一个会话的草稿' },
    });
    expect(w2.ok).toBe(true);
    const ref2 = handoffRef(w2.observation);
    expect(ref2.startsWith('sess-2.')).toBe(true);
    expect(ref2).not.toBe(ref1);

    // readRaw 拿完整交接引用直接读（宿主页面语义），两个引用各自命中自己的值
    expect((await s.readRaw('handoffs', ref1)) as { title: string }).toEqual(draft);
    expect((await s.readRaw('handoffs', ref2)) as { title: string })
      .toEqual({ ...draft, title: '另一个会话的草稿' });
  });

  it('通用分片清单按引用顺序合并数组字段', async () => {
    const s = makeService();
    const first = await s.execute('write', {
      domain: 'handoffs', key: 'chunk-001', value: { items: [{ table: 1 }, { table: 2 }] },
    });
    const second = await s.execute('write', {
      domain: 'handoffs', key: 'chunk-002', value: { items: [{ table: 3 }] },
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    const ref1 = handoffRef(first.observation);
    const ref2 = handoffRef(second.observation);
    const manifest = await s.execute('write', {
      domain: 'handoffs', key: 'manifest',
      value: { $kvChunked: 1, value: { title: '测试杯', round: 1 }, arrays: { matches: [ref1, ref2] } },
    });
    expect(manifest.ok).toBe(true);
    const raw = await s.readRaw('handoffs', handoffRef(manifest.observation));
    expect(raw).toEqual({ title: '测试杯', round: 1, matches: [{ table: 1 }, { table: 2 }, { table: 3 }] });
  });

  it('分片引用缺失时拒绝返回不完整数据', async () => {
    const s = makeService();
    const manifest = await s.execute('write', {
      domain: 'handoffs', key: 'broken',
      value: { $kvChunked: 1, value: { title: '测试杯' }, arrays: { matches: ['sess-1.missing'] } },
    });
    expect(manifest.ok).toBe(true);
    await expect(s.readRaw('handoffs', handoffRef(manifest.observation))).rejects.toThrow('分片');
  });

  it('kv_write 工具定义里提示了结构化域必须传原生对象', () => {
    const s = makeService();
    const writeTool = createKvPrimitives(s).find((p) => p.name === KV_TOOL_NAMES.write);
    expect(writeTool).toBeDefined();
    const valueProp = (writeTool!.definition.parameters as {
      properties: Record<string, { description?: string }>;
    }).properties['value'];
    expect(valueProp?.description).toContain('原生对象');
    expect(valueProp?.description).toContain('不要先转成 JSON 字符串');
  });
});
