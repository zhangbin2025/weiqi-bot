/**
 * event.import 混合配方端到端契约。
 *
 * 用生产同款 OperatorRegistry 装配（createBasicPrimitives + createHostWorkflowOperators）
 * 跑真实配方 DAG：web_fetch(storeOnly) → regex.extract，一次抽出正文图片 URL 清单。
 * 使用确定性生成的微信文章 HTML fixture，避免依赖开发机上的绝对路径和临时文件。
 *
 * 目的：证明模型不再需要试 pattern / 回退 grep / slice 长行；确定性段一次跑完，
 * 且 run_workflow 成功观察把清单回灌给模型（returnToLLM:true）。
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSkillRecipe } from '../SkillRecipe';
import { buildSkillSystemPrompt } from '../SkillSystemPrompt';
import { selectSkills } from '../SkillSelector';
import { createSkillRegistry, buildSkillToolParts } from '../SkillRegistry';
import { createBasicPrimitives } from '../primitives/BasicPrimitives';
import { createKvKit } from '../kv/KvKit';
import { createHostWorkflowOperators } from '../../plugin/HostWorkflowOperators';
import { createOperatorRegistry } from '../../plugin/OperatorRegistry';
import { runWorkflow } from '../WorkflowRunner';
import { buildWorkflowToolParts } from '../WorkflowTool';
import type { WebFetchToolDeps } from '../../chat/WebFetchTool';
import type { SkillRecipe } from '../SkillTypes';

// 默认定位到工作区中的相邻 weiqi-assets 仓库；可通过环境变量覆盖。
const ASSETS = process.env.WEIQI_ASSETS_DIR
  ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../../../weiqi-assets');

function loadRecipe(): SkillRecipe {
  const raw = JSON.parse(readFileSync(`${ASSETS}/skills/event.import/skill.json`, 'utf8'));
  const r = parseSkillRecipe(raw);
  if (!r.ok) throw new Error(`parseSkillRecipe 失败：${r.reason}`);
  return r.skill;
}

/**
 * 生成确定性的长文章 HTML：保留真实配方所需的 data-src 结构、8 个唯一图片 URL
 * 和超过 3 MB 的单行正文，避免测试依赖外部网络或 /tmp 中的人工样本。
 */
function createWechatArticleHtml(): string {
  const imageTags = Array.from({ length: 8 }, (_, index) =>
    `<img data-src="https://mmbiz.qpic.cn/mmbiz_png/test-image-${index}/0?wx_fmt=png" />`,
  ).join('');
  return `<!doctype html><html><body>${imageTags}${'x'.repeat(3_840_000)}</body></html>`;
}

/** 生产同款算子表，但 web_fetch 的 fetchImpl 换成本地 HTML，regex 用同步纯实现免 Worker 跨环境 */
function deps(html: string) {
  const fetchImpl = vi.fn(async (_url: string) =>
    new Response(html, { status: 200, statusText: 'OK', headers: { 'Content-Type': 'text/html' } }),
  ) as unknown as typeof fetch;
  const webDeps: WebFetchToolDeps = {
    proxyUrl: 'https://api.weiqi.lol',
    timeoutMs: 60_000,
    fetchImpl,
    cache: { put() {}, get() { return undefined; }, keys() { return []; } },
  } as WebFetchToolDeps;
  return { webDeps, fetchImpl };
}

/** 与 ChatPage.ts:292 同款：basic web 原语 + KV 原语（kv_write / navigate_to 都在此挂载） */
function skillRegistry(webDeps: WebFetchToolDeps) {
  return createSkillRegistry([
    ...createBasicPrimitives(webDeps),
    ...createKvKit().primitives,
  ]);
}

/** 与 ChatPage.ts:356 同款：basic web 原语进算子表，regex 用同步纯实现免 Worker 跨环境 */
function operatorRegistry(webDeps: WebFetchToolDeps) {
  return createOperatorRegistry({
    primitives: createBasicPrimitives(webDeps),
    hostOperators: createHostWorkflowOperators({ regexRunner: async (m, a) => {
      const { executeRegex } = await import('../../../infrastructure/workflow/regexCore');
      return executeRegex(m, a);
    } }),
    artifacts: { listActive: async () => [] } as never,
  } as never);
}

describe('event.import 混合配方（workflow 抽清单 + 散文读图）', () => {
  it('配方解析：version=9 / workflow+非空 primitives 共存 / opt-in / returnToLLM', () => {
    const s = loadRecipe();
    expect(s.version).toBe(9);
    expect(s.workflow?.steps).toHaveLength(2);
    expect(s.workflow?.steps[0]?.call).toBe('web_fetch');
    expect(s.workflow?.steps[1]?.call).toBe('regex.extract');
    expect(s.primitives).toContain('kv_write');
    expect(s.primitives).toContain('navigate_to');
    expect(s.workflowPromptInChat).toBe(true);
    expect(s.returnToLLM).toBe(true);
    expect(s.inputs).toEqual([{ name: 'url', type: 'string', required: false }]);
    expect(s.routeHint?.some((hint) => hint.includes('PDF'))).toBe(true);
    expect(s.routeHint?.some((hint) => hint.includes('附带'))).toBe(true);
    expect(s.prompt).toContain('用户直接上传 PDF');
    expect(s.prompt).toContain('不要调用旧的宿主赛事 PDF 解析器');
    expect(s.prompt).toContain('直接阅读当前对话中的图片附件');
    expect(s.prompt).toContain('CSV / TSV 表格材料');
    expect(s.routeHint?.some((hint) => hint.includes('CSV'))).toBe(true);
    // 正则固定写在声明里，不是让模型临场猜
    expect(s.workflow?.steps[1]?.args?.['pattern']).toContain('data-src=');
    expect(s.prompt).not.toContain('mode=match');
    expect(s.prompt).toContain('run_workflow');
  });

  it('system 注入 + 工具挂载：opt-in 生效，run_workflow 与散文原语同时在', async () => {
    const s = loadRecipe();
    const { webDeps } = deps('<html></html>');
    const registry = skillRegistry(webDeps);
    const active = selectSkills([s.id], false, [s], registry);
    expect(active).toEqual([s]); // workflow 配方被放行

    const sys = buildSkillSystemPrompt('BASE', active);
    expect(sys).toContain('本轮可用技能');
    expect(sys).toContain('run_workflow'); // 编排 prompt 进了 system

    const parts = buildSkillToolParts(active, registry);
    const names = parts.tools.map((t) => t.name);
    expect(names).toContain('kv_write');
    expect(names).toContain('navigate_to');

    const ops = await operatorRegistry(webDeps);
    const wfParts = buildWorkflowToolParts(active, ops, undefined, false);
    expect(wfParts.tools.map((t) => t.name)).toContain('run_workflow');
  });

  it('微信文章 HTML fixture 跑 DAG：一次抽出 8 个 URL 清单，不回整行、不进模型上下文', async () => {
    const s = loadRecipe();
    const html = createWechatArticleHtml();
    const { webDeps, fetchImpl } = deps(html);
    const ops = await operatorRegistry(webDeps);

    // 第 4 参是 onTrace、第 5 参才是 inputDecls；第 6 参开 stepTrace。
    // 之前把 s.inputs 放到第 4 参会让 inputs 契约失效并造成 result.ok=false。
    const result = await runWorkflow(
      s.workflow!,
      { url: 'https://mp.weixin.qq.com/s/GyTN7IFxPPCkK20vQY5PXg' },
      ops,
      undefined,
      s.inputs,
      true,
    );
    expect(result.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // 两个节点都跑通，正文不回灌：fetch.value 是长全文，仅作为节点间数据，
    // yield 的 urls 才是回灌给模型的清单；观察里不能出现整行 HTML。
    expect(result.stepTrace?.map((n) => n.stepId)).toEqual(['fetch', 'urls']);
    expect(result.stepTrace?.every((n) => n.ok)).toBe(true);

    const urls = result.values['urls'] as unknown;
    expect(Array.isArray(urls)).toBe(true);
    expect((urls as unknown[]).length).toBe(8);
    for (const u of urls as string[]) {
      expect(u.startsWith('https://mmbiz.qpic.cn/')).toBe(true);
      expect(u.length).toBeLessThan(300); // 只回捕获组子串，不是长正文整行
    }
    // 去重生效
    expect(new Set(urls as string[]).size).toBe((urls as string[]).length);
    // 清单总字符数远小于 HTML 正文
    const joined = (urls as string[]).join('\\n');
    expect(joined.length).toBeLessThan(2000);
    expect(html.length).toBeGreaterThan(3_000_000);
  });
});
