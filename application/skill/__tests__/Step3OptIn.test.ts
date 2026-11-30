/**
 * ③ workflowPromptInChat opt-in：解析契约 + system 注入 + chat 工具挂载。
 *
 * 目的（用户 2026-11-29 三步走第 ③ 步）：复杂技能在同一轮散文 ToolLoop 里
 * 既用 workflow 跑确定性段省 token，又保留 web_read_image 多模态 / 语言分析工具。
 * 唯一缺口是 buildSkillSystemPrompt 把带 workflow 的配方全过滤掉，故加显式 opt-in。
 */
import { describe, it, expect } from 'vitest';
import { parseSkillRecipe } from '../SkillRecipe';
import { buildSkillSystemPrompt } from '../SkillSystemPrompt';
import type { SkillRecipe, WorkflowSpec } from '../SkillTypes';

const base = 'BASE_SYSTEM_PROMPT';
const wf: WorkflowSpec = { steps: [{ id: 'only', call: 'echo', yield: true }] };

function raw(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1, id: 'user.demo.workflow', version: 1, name: '演示',
    summary: '摘要', prompt: '编排提示',
    primitives: ['web_read_image'],
    workflow: { steps: [{ id: 'only', call: 'echo', yield: true }] },
    ...over,
  };
}

function recipe(over: Partial<SkillRecipe> = {}): SkillRecipe {
  return {
    schemaVersion: 1, id: 'user.demo.workflow', version: 1, name: '演示',
    summary: '摘要', primitives: ['web_read_image'], prompt: '编排提示',
    workflow: wf,
    ...over,
  };
}

describe('parseSkillRecipe：workflowPromptInChat 可选布尔', () => {
  it('缺省 / 不写：skill 上不带该字段（老配方零回归）', () => {
    const r = parseSkillRecipe(raw());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.skill.workflowPromptInChat).toBeUndefined();
    expect('workflowPromptInChat' in r.skill).toBe(false); // exactOptionalPropertyTypes
  });

  it('显式 true / false 都原样保留', () => {
    for (const v of [true, false]) {
      const r = parseSkillRecipe(raw({ workflowPromptInChat: v }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.skill.workflowPromptInChat).toBe(v);
    }
  });

  it('给了非 boolean 明确拒绝，不静默吞掉', () => {
    for (const v of ['true', 1, null, {}]) {
      const r = parseSkillRecipe(raw({ workflowPromptInChat: v }));
      expect(r.ok, String(v)).toBe(false);
      if (!r.ok) expect(r.reason).toContain('workflowPromptInChat');
    }
  });

  it('接受宿主提供的 today 时区日期占位符，并拒绝未知占位符', () => {
    const accepted = parseSkillRecipe(raw({ workflow: { steps: [
      { id: 'date', call: 'json.parse', args: { text: '"{{today.Asia/Shanghai}}"' } },
      { id: 'utc', call: 'echo', args: { date: '{{today}}' } },
    ] } }));
    expect(accepted.ok).toBe(true);

    const rejected = parseSkillRecipe(raw({ workflow: { steps: [
      { id: 'date', call: 'echo', args: { date: '{{tomorrow}}' } },
    ] } }));
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.reason).toContain('不支持的 Workflow 占位符');
  });

  it('散文配方也能带该字段（解析层不拒，只是注入层不用它）', () => {
    const r = parseSkillRecipe(raw({ workflow: undefined, workflowPromptInChat: true }));
    expect(r.ok).toBe(true);
  });
});

describe('buildSkillSystemPrompt：显式 opt-in 才注入 workflow 配方 prompt', () => {
  it('未 opt-in 的 workflow 配方：逐字返回 base（2026-11-23 收窄行为零回归）', () => {
    const out = buildSkillSystemPrompt(base, [recipe()]);
    expect(out).toBe(base);
    expect(out).not.toContain('编排提示');
    expect(out).not.toContain('本轮可用技能');
  });

  it('workflowPromptInChat:false 与缺省同义，仍不注入', () => {
    const out = buildSkillSystemPrompt(base, [recipe({ workflowPromptInChat: false })]);
    expect(out).toBe(base);
  });

  it('workflowPromptInChat:true：prompt 随散文块注入，SKILL_FOOTER 只送一次', () => {
    const out = buildSkillSystemPrompt(base, [recipe({ workflowPromptInChat: true })]);
    expect(out.startsWith(`${base}\n\n本轮可用技能：\n- 名称：摘要\n  使用提示：编排提示\n`)).toBe(true);
    expect(out).toContain('技能只是提示，实际能力以本轮工具为准');
    // 尾句不重复
    expect(out.split('技能只是提示，实际能力以本轮工具为准').length - 1).toBe(1);
  });

  it('散文 + 未 opt-in workflow + opt-in workflow 混合：只渲染前两类中的散文与 opt-in', () => {
    const prose = recipe({ id: 'p', workflow: undefined, summary: '散文摘要', prompt: '散文提示' });
    const plainWf = recipe({ id: 'w1', summary: '普通工作流', prompt: '不该进' });
    const opted = recipe({ id: 'w2', workflowPromptInChat: true, summary: '混合工作流', prompt: '该进' });
    const out = buildSkillSystemPrompt(base, [prose, plainWf, opted]);
    expect(out).toContain('散文摘要');
    expect(out).toContain('散文提示');
    expect(out).toContain('混合工作流');
    expect(out).toContain('该进');
    expect(out).not.toContain('普通工作流');
    expect(out).not.toContain('不该进');
    expect(out.split('本轮可用技能：').length - 1).toBe(1);
    expect(out.split('技能只是提示，实际能力以本轮工具为准').length - 1).toBe(1);
  });

  it('空 active 永远零额外 token', () => {
    expect(buildSkillSystemPrompt(base, [])).toBe(base);
  });
});
