/**
 * 插件开发工具集契约测试
 *
 * 核心验收：根治「第一版快、验收后迭代做不下去」——
 * 新建 / 第二版 / 第三版全部走同一个 plugin_write 执行器，没有重载特殊循环、
 * 没有 verifier、没有 diff 闸门。每次写入都做确定性试算并按扩展点行为回填观察。
 *
 * 同时锁住：试算失败不落库、调试不修改工件、历史/回滚/启停/应用/删除，
 * 以及 plugin_apply 必须兼容赛事页选择键。
 */

import { describe, it, expect, vi } from 'vitest';
import { createPluginToolKit, PLUGIN_TOOL_NAMES, type PluginToolDeps } from '../PluginTools';
import { PluginArtifactService } from '../PluginArtifactService';
import { PluginContextProvider } from '../PluginContextProvider';
import { InMemoryPluginArtifactStore } from '@infrastructure/plugin/InMemoryPluginArtifactStore';
import { PluginValidator } from '@domain/plugin/PluginValidator';
import { RANKING_SPEC, RANKING_POINT_ID, type IPluginRuntime, type PluginRunResult } from '@domain/plugin/types';
import type { RankingOutput } from '@domain/ranking/types';

/** 合法输出：覆盖样例里的 3 名真实选手（甲/乙/丙），不新增、不缺失 */
function validOutput(extraLabel = '积分'): RankingOutput {
  return {
    columns: [{ key: 'score', label: extraLabel }],
    rows: [
      { id: 1, name: '甲', rank: 1, cells: { score: 2 } },
      { id: 2, name: '乙', rank: 2, cells: { score: 2 } },
      { id: 3, name: '丙', rank: 3, cells: { score: 2 } },
    ],
  };
}

const okRun = (label = '积分'): PluginRunResult =>
  ({ ok: true, output: validOutput(label), logs: [], elapsedMs: 1 });

const CODE_V1 = 'function rank(input){ return { columns:[], rows:[] } } /* v1 */';
const CODE_V2 = 'function rank(input){ return { columns:[], rows:[] } } /* v2 */';
const CODE_V3 = 'function rank(input){ return { columns:[], rows:[] } } /* v3 */';

interface Harness {
  deps: PluginToolDeps;
  artifacts: PluginArtifactService;
  runtime: { run: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> };
  applySelection: ReturnType<typeof vi.fn>;
  store: InMemoryPluginArtifactStore;
}

function harness(opts: {
  runResult?: PluginRunResult;
  runImpl?: (code: string, input: unknown) => Promise<PluginRunResult>;
} = {}): Harness {
  const store = new InMemoryPluginArtifactStore();
  const artifacts = new PluginArtifactService(store);
  const snapshot = new PluginContextProvider(store);
  const run = opts.runImpl
    ? vi.fn(opts.runImpl)
    : vi.fn(async () => opts.runResult ?? okRun());
  const runtime = { run, dispose: vi.fn() } as unknown as IPluginRuntime & {
    run: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn>;
  };
  const applySelection = vi.fn(async (_id: string | undefined) => undefined);
  return {
    deps: {
      artifacts, runtime, snapshot,
      validator: new PluginValidator(),
      applySelection,
    },
    artifacts, runtime, applySelection, store,
  };
}

/** 直接调某个执行器，模拟一次 tool_call */
async function call(h: Harness, name: string, args: Record<string, unknown>) {
  const kit = createPluginToolKit(h.deps);
  const exec = kit.executors[name];
  if (!exec) throw new Error(`没有执行器 ${name}`);
  return exec(JSON.stringify(args));
}

describe('createPluginToolKit', () => {
  it('暴露 9 个工具声明 + 动态 system + maxTurns', async () => {
    const h = harness();
    const kit = createPluginToolKit(h.deps);
    expect(kit.tools.map((t) => t.name)).toEqual([
      'plugin_list', 'plugin_show', 'plugin_history', 'plugin_write', 'plugin_debug',
      'plugin_toggle', 'plugin_delete', 'plugin_apply', 'plugin_rollback', 'plugin_rename',
    ]);
    expect(kit.maxTurns).toBeGreaterThan(1);
    const sys = await kit.systemPrompt();
    expect(sys).toContain('plugin_write');
    expect(sys).toContain('当前没有任何插件');
  });

  it('system 实时读清单：新建后立刻能看到插件（不依赖会话历史）', async () => {
    const h = harness();
    await h.artifacts.create({
      name: '插件1', intent: '同分比胜局', code: CODE_V1,
      pointId: RANKING_POINT_ID, origin: 'llm', spec: RANKING_SPEC,
    });
    const kit = createPluginToolKit(h.deps);
    const sys = await kit.systemPrompt();
    expect(sys).toContain('插件1');
    expect(sys).toContain('同分比胜局');
  });
});

describe('提示词插件', () => {
  it('plugin_write 可创建仅覆盖指定 Prompt ID 的插件，且默认停用', async () => {
    const code = "function apply(input) { return { 'chat.conversation.system': '用户自定义提示词' }; }";
    const h = harness({
      runImpl: async () => ({
        ok: true, output: { 'chat.conversation.system': '用户自定义提示词' }, logs: [], elapsedMs: 1,
      }),
    });
    const result = await call(h, PLUGIN_TOOL_NAMES.write, {
      pointId: 'prompt', name: '自定义对话提示词', intent: '覆盖默认对话提示词', code,
    });
    expect(result.ok).toBe(true);
    const entries = await h.artifacts.list();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.pointId).toBe('prompt');
    expect(entries[0]?.enabled).toBe(false);
    expect(entries[0]?.code).toBe(code);
  });
});

describe('plugin_write：创建与迭代修订同构（核心）', () => {
  it('新建 → 第二版 → 第三版：同一个工具、同一条试算路径，版本链递增', async () => {
    const h = harness({
      // 每版返回不同列名，证明观察确实来自「这一版」的试算
      runImpl: async (code: string) => okRun(
        code.includes('v3') ? '第三版' : code.includes('v2') ? '第二版' : '第一版',
      ),
    });

    const v1 = await call(h, PLUGIN_TOOL_NAMES.write, { intent: '按积分排名', code: CODE_V1 });
    expect(v1.ok).toBe(true);
    expect(v1.observation).toContain('已新建插件候选');
    expect(v1.observation).toContain('第一版');
    expect(v1.code).toBe(CODE_V1);

    const list = await h.artifacts.list();
    const id = list[0]!.id;
    expect(list[0]!.version).toBe(1);
    expect(list[0]!.enabled).toBe(false); // 人工闸门：候选默认停用

    const v2 = await call(h, PLUGIN_TOOL_NAMES.write, {
      artifactId: id, code: CODE_V2, feedback: '加一列胜局',
    });
    expect(v2.ok).toBe(true);
    expect(v2.observation).toContain('v1 → v2');
    expect(v2.observation).toContain('第二版');

    const v3 = await call(h, PLUGIN_TOOL_NAMES.write, {
      artifactId: id, code: CODE_V3, feedback: '再改一次顺序',
    });
    expect(v3.ok).toBe(true);
    expect(v3.observation).toContain('v2 → v3');
    expect(v3.observation).toContain('第三版');

    const final = await h.artifacts.get(id);
    expect(final!.version).toBe(3);
    expect(final!.code).toBe(CODE_V3);
    expect(final!.history).toHaveLength(3);
    expect(final!.history[0]!.code).toBe(CODE_V1);
    expect(final!.history[1]!.code).toBe(CODE_V2);
    expect(final!.history[2]!.code).toBe(CODE_V3);
    expect(final!.intent).toBe('按积分排名'); // 修订不丢原始需求
  });

  it('试算失败不落库，失败原因作为观察回喂（模型下一轮自行修正）', async () => {
    const h = harness({
      runResult: {
        ok: false, phase: 'runtime', error: { name: 'TypeError', message: 'p is undefined' },
        logs: [], elapsedMs: 1,
      },
    });
    const r = await call(h, PLUGIN_TOOL_NAMES.write, { intent: '坏代码', code: CODE_V1 });
    expect(r.ok).toBe(false);
    expect(r.observation).toContain('试算失败');
    expect(r.observation).toContain('p is undefined');
    expect(r.code).toBe(CODE_V1); // 源码随观察回喂，便于下一轮改
    expect(await h.artifacts.list()).toHaveLength(0); // 没落库
  });

  it('输出不符契约：观察含具体行/列定位与全量填写要求，不只给一句笼统错误', async () => {
    // 复现实测症状：columns 声明 direct 列，但只给部分行填了它
    const h = harness({
      runResult: {
        ok: true,
        output: {
          columns: [{ key: 'score', label: '积分' }, { key: 'direct', label: '直胜' }],
          rows: [
            { id: 1, name: '甲', rank: 1, cells: { score: 2, direct: 1 } },
            { id: 2, name: '乙', rank: 2, cells: { score: 0 } },
            { id: 3, name: '丙', rank: 3, cells: { score: 2 } },
          ],
        },
        logs: [], elapsedMs: 1,
      },
    });
    const r = await call(h, PLUGIN_TOOL_NAMES.write, { intent: '带直胜列', code: CODE_V1 });
    expect(r.ok).toBe(false);
    expect(r.observation).toContain('rows[].cells.direct');
    expect(r.observation).toContain('第 2 行');
    expect(r.observation).toContain('cells.direct');
    expect(r.observation).toContain('columns 的每个 key 都必须在每一行');
    expect(r.observation).toContain('plugin_debug'); // 给出可先验算的下一步
    expect(r.code).toBe(CODE_V1);
    expect(await h.artifacts.list()).toHaveLength(0);
  });

  it('代码预检不通过（含 require）不进沙箱、不落库', async () => {
    const h = harness();
    const r = await call(h, PLUGIN_TOOL_NAMES.write, {
      intent: '危险代码', code: 'const x = require("fs"); function rank(i){ return i }',
    });
    expect(r.ok).toBe(false);
    expect(r.observation).toContain('代码预检未通过');
    expect(h.runtime.run).not.toHaveBeenCalled();
    expect(await h.artifacts.list()).toHaveLength(0);
  });

  it('新建缺 intent / 修订的 id 不存在 → 明确失败观察，不乱建', async () => {
    const h = harness();
    expect((await call(h, PLUGIN_TOOL_NAMES.write, { code: CODE_V1 })).observation)
      .toContain('必须给 intent');
    expect((await call(h, PLUGIN_TOOL_NAMES.write, { artifactId: 'plugin:nope', code: CODE_V1 })).observation)
      .toContain('找不到插件');
    expect(await h.artifacts.list()).toHaveLength(0);
  });

  it('模型带 ```js 代码围栏时自动剥掉', async () => {
    const h = harness();
    const r = await call(h, PLUGIN_TOOL_NAMES.write, {
      intent: '带围栏', code: '```js\n' + CODE_V1 + '\n```',
    });
    expect(r.ok).toBe(true);
    expect((await h.artifacts.list())[0]!.code).toBe(CODE_V1);
  });
});

describe('plugin_debug：试算不修改工件', () => {
  it('临时源码 + 自定义 matches：用自定义输入试算，不落库', async () => {
    // 统一契约后 rows 必须覆盖「本次传入」对阵里的选手，故 mock 输出要按自定义
    // matches 构造（默认夹具 validOutput 是内置样例的 甲/乙/丙，会被判「新增选手」）。
    const customMatches = [
      { bout: 1, p1Id: 9, p1Name: 'X', p1Score: 2, p2Id: 8, p2Name: 'Y', p2Score: 0 },
    ];
    const customOutput: RankingOutput = {
      columns: [{ key: 'score', label: '积分' }],
      rows: [
        { id: 9, name: 'X', rank: 1, cells: { score: 2 } },
        { id: 8, name: 'Y', rank: 2, cells: { score: 0 } },
      ],
    };
    const h = harness({
      runResult: { ok: true, output: customOutput, logs: [], elapsedMs: 1 },
    });
    const r = await call(h, PLUGIN_TOOL_NAMES.debug, { code: CODE_V1, matches: customMatches });
    expect(r.ok).toBe(true);
    expect(r.observation).toContain('自定义对阵表');
    expect(r.observation).toContain('不修改任何工件');
    const passed = h.runtime.run.mock.calls[0]![1] as { matches: unknown[] };
    expect(passed.matches).toEqual(customMatches);
    expect(await h.artifacts.list()).toHaveLength(0);
  });

  it('已存插件按 id 试算；非法 matches 给明确诊断', async () => {
    const h = harness();
    const a = await h.artifacts.create({
      name: '规则', intent: 'x', code: CODE_V1,
      pointId: RANKING_POINT_ID, origin: 'llm', spec: RANKING_SPEC,
    });
    const ok = await call(h, PLUGIN_TOOL_NAMES.debug, { artifactId: a.id });
    expect(ok.ok).toBe(true);
    expect(ok.observation).toContain('内置代表性样例');
    const bad = await call(h, PLUGIN_TOOL_NAMES.debug, { code: CODE_V1, matches: [{ bout: 1 }] });
    expect(bad.ok).toBe(false);
    expect(bad.observation).toContain('缺少');
  });

  it('code 与 artifactId 都没给 → 明确要求至少给一个', async () => {
    const h = harness();
    expect((await call(h, PLUGIN_TOOL_NAMES.debug, {})).observation).toContain('code 或 artifactId');
  });
});

describe('查看 / 历史 / 启停 / 回滚 / 删除 / 应用', () => {
  async function seeded() {
    const h = harness();
    const a = await h.artifacts.create({
      name: '规则', intent: 'x', code: CODE_V1,
      pointId: RANKING_POINT_ID, origin: 'llm', spec: RANKING_SPEC,
    });
    await h.artifacts.revise(a.id, { code: CODE_V2, trigger: 'user-feedback', feedback: '改一版' });
    return { h, id: a.id };
  }

  it('plugin_list / show / history 读真实工件', async () => {
    const { h, id } = await seeded();
    expect((await call(h, PLUGIN_TOOL_NAMES.list, {})).observation).toContain('规则');
    const show = await call(h, PLUGIN_TOOL_NAMES.show, { artifactId: id });
    expect(show.observation).toContain('【完整源码】');
    expect(show.code).toBe(CODE_V2);
    const showV1 = await call(h, PLUGIN_TOOL_NAMES.show, { artifactId: id, version: 1 });
    expect(showV1.code).toBe(CODE_V1);
    const hist = await call(h, PLUGIN_TOOL_NAMES.history, { artifactId: id });
    expect(hist.observation).toContain('共 2 个版本');
    expect(hist.observation).toContain('改一版');
  });

  it('plugin_toggle 启停：省略 enabled 翻转，状态真实写入', async () => {
    const { h, id } = await seeded();
    expect((await call(h, PLUGIN_TOOL_NAMES.toggle, { artifactId: id })).observation).toContain('已启用');
    expect((await h.artifacts.get(id))!.enabled).toBe(true);
    expect((await call(h, PLUGIN_TOOL_NAMES.toggle, { artifactId: id })).observation).toContain('已停用');
    expect((await h.artifacts.get(id))!.enabled).toBe(false);
    expect((await call(h, PLUGIN_TOOL_NAMES.toggle, { artifactId: id, enabled: false })).observation)
      .toContain('原本就停用');
  });

  it('plugin_apply：停用插件拒绝应用；启用后写入选择；省略 id 切回内置', async () => {
    const { h, id } = await seeded();
    expect((await call(h, PLUGIN_TOOL_NAMES.apply, { artifactId: id })).observation).toContain('目前停用');
    expect(h.applySelection).not.toHaveBeenCalled();

    await h.artifacts.setEnabled(id, true);
    const applied = await call(h, PLUGIN_TOOL_NAMES.apply, { artifactId: id });
    expect(applied.ok).toBe(true);
    expect(h.applySelection).toHaveBeenCalledWith(id);

    const back = await call(h, PLUGIN_TOOL_NAMES.apply, {});
    expect(back.observation).toContain('已切回内置口径');
    expect(h.applySelection).toHaveBeenLastCalledWith(undefined);
  });

  it('plugin_rollback：历史源码也要过同一试算，产生新版本并保留全部快照', async () => {
    const { h, id } = await seeded();
    const r = await call(h, PLUGIN_TOOL_NAMES.rollback, { artifactId: id, version: 1 });
    expect(r.ok).toBe(true);
    expect(r.observation).toContain('回滚到 v1');
    expect(r.observation).toContain('v3'); // 2 → 新版本 3
    const final = await h.artifacts.get(id);
    expect(final!.version).toBe(3);
    expect(final!.code).toBe(CODE_V1); // 内容回到 v1
    expect(final!.history).toHaveLength(3); // 旧快照全保留
    expect((await call(h, PLUGIN_TOOL_NAMES.rollback, { artifactId: id, version: 99 })).observation)
      .toContain('没有 v99');
  });

  it('plugin_delete 真删除，之后 list/show 明确找不到', async () => {
    const { h, id } = await seeded();
    expect((await call(h, PLUGIN_TOOL_NAMES.delete, { artifactId: id })).ok).toBe(true);
    expect(await h.artifacts.list()).toHaveLength(0);
    expect((await call(h, PLUGIN_TOOL_NAMES.show, { artifactId: id })).observation).toContain('找不到插件');
  });
});

describe('参数健壮性（失败一律变观察，不抛给 loop）', () => {
  it('非法 JSON / 缺必填参数 → 失败观察而非异常', async () => {
    const h = harness();
    const kit = createPluginToolKit(h.deps);
    expect((await kit.executors[PLUGIN_TOOL_NAMES.show]!('not json')).ok).toBe(false);
    expect((await kit.executors[PLUGIN_TOOL_NAMES.show]!('{}')).observation).toContain('缺少 artifactId');
    expect((await kit.executors[PLUGIN_TOOL_NAMES.toggle]!('[]')).ok).toBe(false);
  });
});


describe('试算失败标记 repairable（修复延续不占决策预算）', () => {
  /** 让沙箱抛异常，走 trial 的「验收失败」分支，不依赖 PluginRunResult 形状 */
  const broken = (opts: Parameters<typeof harness>[0] = {}) =>
    harness({ ...opts, runImpl: async () => { throw new Error('沙箱炸了'); } });

  it('plugin_write 试算失败 → repairable=true，且不落库', async () => {
    const h = broken();
    const out = await call(h, PLUGIN_TOOL_NAMES.write, { code: CODE_V1, intent: '测试' });
    expect(out.ok).toBe(false);
    expect(out.repairable).toBe(true);
    expect(await h.artifacts.list()).toHaveLength(0);
  });

  it('plugin_write 试算通过 → 不带标记', async () => {
    const h = harness();
    const out = await call(h, PLUGIN_TOOL_NAMES.write, { code: CODE_V1, intent: '测试' });
    expect(out.ok).toBe(true);
    expect(out.repairable).toBeUndefined();
  });

  it('plugin_debug 试算失败带 repairable；参数错误不带 repairable（只读包装统一给 preparatory）', async () => {
    const h = broken();
    const failed = await call(h, PLUGIN_TOOL_NAMES.debug, { code: CODE_V1 });
    expect(failed.ok).toBe(false);
    expect(failed.repairable).toBe(true);
    const badArgs = await call(h, PLUGIN_TOOL_NAMES.debug, { matches: 'not array' });
    expect(badArgs.ok).toBe(false);
    expect(badArgs.repairable).toBeUndefined();
    expect(badArgs.preparatory).toBe(true); // 只读包装统一打标，不占决策预算
  });
});


describe('只读工具标记 preparatory（准备动作不占决策预算）', () => {
  it('list / show / history / debug 成功 → preparatory=true', async () => {
    const h = harness();
    const created = await h.artifacts.create({
      name: '测试', intent: '测试', code: CODE_V1,
      pointId: RANKING_POINT_ID, origin: 'llm', spec: RANKING_SPEC,
    });
    const kit = createPluginToolKit(h.deps);
    const listOut = await kit.executors[PLUGIN_TOOL_NAMES.list]!('{}');
    const showOut = await kit.executors[PLUGIN_TOOL_NAMES.show]!(JSON.stringify({ artifactId: created.id }));
    const histOut = await kit.executors[PLUGIN_TOOL_NAMES.history]!(JSON.stringify({ artifactId: created.id }));
    const debugOut = await kit.executors[PLUGIN_TOOL_NAMES.debug]!(JSON.stringify({ code: CODE_V1 }));
    for (const out of [listOut, showOut, histOut, debugOut]) {
      expect(out.ok).toBe(true);
      expect(out.preparatory).toBe(true);
    }
  });

  it('状态变更工具 write 成功不带 preparatory（仍是逐次自主决策）', async () => {
    const h = harness();
    const kit = createPluginToolKit(h.deps);
    const out = await kit.executors[PLUGIN_TOOL_NAMES.write]!(
      JSON.stringify({ code: CODE_V1, intent: '测试' }),
    );
    expect(out.ok).toBe(true);
    expect(out.preparatory).toBeUndefined();
  });

  it('debug 试算失败保持 repairable，不被 preparatory 覆盖', async () => {
    const h = harness({ runImpl: async () => { throw new Error('沙箱炸了'); } });
    const kit = createPluginToolKit(h.deps);
    const out = await kit.executors[PLUGIN_TOOL_NAMES.debug]!(JSON.stringify({ code: CODE_V1 }));
    expect(out.ok).toBe(false);
    expect(out.repairable).toBe(true);
    expect(out.preparatory).toBeUndefined();
  });
});


describe('plugin_toggle 刷新算子表快照（阶段三整改）', () => {
  it('⑤ 状态成功变更后调用 onArtifactChange；状态未变 / 找不到插件不调', async () => {
    const onArtifactChange = vi.fn(async () => {});
    const h = harness();
    h.deps.onArtifactChange = onArtifactChange;
    const created = await h.artifacts.create({
      name: '规则', intent: 'x', code: CODE_V1,
      pointId: RANKING_POINT_ID, origin: 'llm', spec: RANKING_SPEC,
    });
    const id = created.id;

    // 状态未变（默认停用，再显式停用）：不改 enabled，不刷新
    const unchanged = await call(h, PLUGIN_TOOL_NAMES.toggle, { artifactId: id, enabled: false });
    expect(unchanged.observation).toContain('原本就停用');
    expect(onArtifactChange).not.toHaveBeenCalled();

    // 找不到插件（失败路径）：不刷新
    const missing = await call(h, PLUGIN_TOOL_NAMES.toggle, { artifactId: 'plugin:不存在:xxx' });
    expect(missing.ok).toBe(false);
    expect(onArtifactChange).not.toHaveBeenCalled();

    // 停用 → 启用：成功变更，刷新一次
    const enabled = await call(h, PLUGIN_TOOL_NAMES.toggle, { artifactId: id, enabled: true });
    expect(enabled.ok).toBe(true);
    expect((await h.artifacts.get(id))!.enabled).toBe(true);
    expect(onArtifactChange).toHaveBeenCalledTimes(1);

    // 启用 → 停用：成功变更，再刷新一次
    const disabled = await call(h, PLUGIN_TOOL_NAMES.toggle, { artifactId: id });
    expect(disabled.observation).toContain('已停用');
    expect(onArtifactChange).toHaveBeenCalledTimes(2);
  });
  it('plugin_write 新建可用 newId 指定发布用 id（合法即用，不给仍生成）', async () => {
    const h = harness();
    const kit = createPluginToolKit(h.deps);
    const r = await call(h, PLUGIN_TOOL_NAMES.write, {
      intent: '按积分排名', code: CODE_V1, newId: 'ranking.by-wins', slug: 'wins',
    });
    expect(r.ok).toBe(true);
    const a = await h.artifacts.get('ranking.by-wins');
    expect(a).not.toBeNull();
    expect(a?.slug).toBe('wins');
    expect(a?.version).toBe(1);
    // 不给 newId 仍走宿主生成（随机式），两条不冲突
    const r2 = await call(h, PLUGIN_TOOL_NAMES.write, { intent: '另一个', code: CODE_V1 });
    expect(r2.ok).toBe(true);
    expect((await h.artifacts.list()).length).toBe(2);
    expect(kit.tools.map((t) => t.name)).toContain('plugin_rename');
  });

  it('plugin_write 新建拒绝非法 / 重名的 newId，且不落库', async () => {
    const h = harness();
    const bad = await call(h, PLUGIN_TOOL_NAMES.write, {
      intent: '按积分排名', code: CODE_V1, newId: 'plugin:中文:1',
    });
    expect(bad.ok).toBe(false);
    expect(bad.observation).toContain('不合法');
    expect(await h.artifacts.list()).toEqual([]);

    const first = await call(h, PLUGIN_TOOL_NAMES.write, {
      intent: '按积分排名', code: CODE_V1, newId: 'ranking.first',
    });
    expect(first.ok).toBe(true);
    const dup = await call(h, PLUGIN_TOOL_NAMES.write, {
      intent: '第二个', code: CODE_V1, newId: 'ranking.first',
    });
    expect(dup.ok).toBe(false);
    expect(dup.observation).toContain('占用');
    expect((await h.artifacts.list()).length).toBe(1);
  });

  it('plugin_rename：只换 id，版本 / 启停 / slug / 源码不变，并同步选中键', async () => {
    const h = harness();
    const created = await call(h, PLUGIN_TOOL_NAMES.write, {
      intent: '按积分排名', code: CODE_V1, slug: 'wins',
    });
    expect(created.ok).toBe(true);
    const oldId = (await h.artifacts.list())[0]!.id;
    await h.artifacts.setEnabled(oldId, true);
    // 让装配根语义里的「选中键」回调可观测：直接注入一个 spy
    h.deps.onArtifactRenamed = vi.fn(async () => undefined);
    const r = await call(h, PLUGIN_TOOL_NAMES.rename, {
      artifactId: oldId, newId: 'ranking.readable',
    });
    expect(r.ok).toBe(true);
    expect(r.observation).toContain('只换了发布用 id');
    expect(h.deps.onArtifactRenamed).toHaveBeenCalledWith(oldId, 'ranking.readable');
    expect(await h.artifacts.get(oldId)).toBeNull();
    const moved = await h.artifacts.get('ranking.readable');
    expect(moved?.version).toBe(1);
    expect(moved?.enabled).toBe(true);
    expect(moved?.slug).toBe('wins');
    expect(moved?.code).toBe(CODE_V1);
    expect(moved?.history.length).toBe(1);
  });

  it('plugin_rename 拒绝非法 id / 重名 / 在线安装件 / 不存在的工件', async () => {
    const h = harness();
    const a = await h.artifacts.create({
      name: '插件1', intent: '同分比胜局', code: CODE_V1,
      pointId: RANKING_POINT_ID, origin: 'llm', spec: RANKING_SPEC,
    });
    const b = await h.artifacts.create({
      name: '插件2', intent: '另一种', code: CODE_V1,
      pointId: RANKING_POINT_ID, origin: 'llm', spec: RANKING_SPEC,
      id: 'ranking.taken',
    });
    const bad = await call(h, PLUGIN_TOOL_NAMES.rename, { artifactId: a.id, newId: 'Bad:中文' });
    expect(bad.ok).toBe(false);
    expect(bad.observation).toContain('不合法');
    const dup = await call(h, PLUGIN_TOOL_NAMES.rename, { artifactId: a.id, newId: b.id });
    expect(dup.ok).toBe(false);
    expect(dup.observation).toContain('占用');
    const missing = await call(h, PLUGIN_TOOL_NAMES.rename, { artifactId: 'nope', newId: 'ranking.ok' });
    expect(missing.ok).toBe(false);
    // 在线安装件：create 时带 catalogRef → 只读（PluginCatalogService 安装路径同款）
    const online = await h.artifacts.create({
      name: '在线件', intent: '在线', code: CODE_V1,
      pointId: RANKING_POINT_ID, origin: 'manual', spec: RANKING_SPEC,
      catalogRef: { registryUrl: 'https://x', resourceId: 'workflow-operator.x' },
    });
    const ro = await call(h, PLUGIN_TOOL_NAMES.rename, { artifactId: online.id, newId: 'ranking.online' });
    expect(ro.ok).toBe(false);
    expect(ro.observation).toContain('在线安装的插件');
  });

});
