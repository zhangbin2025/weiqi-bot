/**
 * ③ chat 角色散文编排调 workflow 的端到端挂载契约。
 *
 * 验证：命中一条「workflow + primitives + workflowPromptInChat:true」配方时，
 * 同一轮 ToolKit 里同时有 run_workflow（确定性段）与散文原语工具（多模态/语言分析），
 * system 里有这条配方的编排 prompt。未 opt-in 时 system 逐字保持 base 语义。
 */
import { describe, it, expect, vi } from 'vitest';
import { ChatUseCase } from '../ChatUseCase';
import type { ChatRoleId } from '../ChatRole';
import type { IModelGateway } from '../../model/IModelGateway';
import type { ChatHistoryManager } from '../../assistant/ChatHistoryManager';
import type { IMessageRenderer } from '../../assistant/IMessageRenderer';
import { createSkillRegistry } from '../../skill/SkillRegistry';
import type { SkillRecipe } from '../../skill/SkillTypes';
import { createBasicPrimitives } from '../../skill/primitives/BasicPrimitives';
import type { SkillDevKit } from '../../skill/dev/SkillDevTools';
import type { OperatorRegistry } from '../../plugin/OperatorRegistry';
import type { OperatorSpec } from '@domain/plugin/types';

const HYBRID: SkillRecipe = {
  schemaVersion: 1,
  id: 'user.hybrid',
  version: 1,
  name: '混合技能',
  summary: '确定性段走 workflow，读图与语言分析留给模型',
  primitives: ['web_read_image'],
  prompt: '先 run_workflow 拿清单，再逐张 web_read_image 看图并做分析输出',
  workflow: { steps: [{ id: 'urls', call: 'echo', yield: true }] },
  workflowPromptInChat: true,
};

const webDeps = {
  proxyUrl: 'https://api.weiqi.lol', timeoutMs: 60_000,
  fetchImpl: vi.fn() as unknown as typeof fetch,
};

function gateway() {
  return {
    isReady: vi.fn(() => true),
    execute: vi.fn().mockResolvedValue({ text: '好的', truncated: false }),
  } as unknown as IModelGateway & { execute: ReturnType<typeof vi.fn> };
}
function history() {
  const store: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  return {
    getMessages: vi.fn(() => store),
    getCurrentSession: vi.fn(() => ({ sessionId: 's1', messages: store })),
    addMessage: vi.fn(async (m: { role: 'user' | 'assistant'; content: string }) => {
      const saved = { ...m, timestamp: 1 };
      store.push(saved);
      return saved;
    }),
    setCurrentSessionTitle: vi.fn().mockResolvedValue(undefined),
  } as unknown as ChatHistoryManager;
}
function renderer() {
  return {
    renderMessage: vi.fn().mockResolvedValue(undefined),
    clearMessages: vi.fn(), showTyping: vi.fn(), hideTyping: vi.fn(),
    showCountdownJump: vi.fn(), renderPluginTrace: vi.fn().mockResolvedValue(undefined),
    beginPluginTrace: vi.fn().mockReturnValue(true), appendPluginTraceStep: vi.fn(),
    finishPluginTrace: vi.fn(),
  } as unknown as IMessageRenderer;
}
function devKit(): SkillDevKit {
  return {
    tools: [], executors: {}, systemSuffix: '【技能开发能力】',
  };
}
function operatorRegistry(): OperatorRegistry {
  const specs = new Map<string, OperatorSpec>();
  return { specs, get: (n: string) => specs.get(n), run: async () => ({ value: null }) };
}

function make(roleId: ChatRoleId, gw: ReturnType<typeof gateway>, recipe: SkillRecipe) {
  const skills = {
    loadSkills: async () => [recipe],
    primitives: createSkillRegistry(createBasicPrimitives(webDeps)),
    devKit: devKit(),
    // 本轮路由命中这条混合技能
    routeSkills: async () => [recipe.id],
  };
  return new ChatUseCase(
    gw, history(), renderer(), undefined, () => roleId, webDeps, skills,
    undefined, operatorRegistry(),
  );
}

function firstRequest(gw: ReturnType<typeof gateway>): {
  tools?: Array<{ name: string; description?: string }>;
  messages: Array<{ role: string; content: string }>;
} {
  return gw.execute.mock.calls[0]![0] as never;
}

describe('chat 散文编排调 workflow（workflowPromptInChat opt-in）', () => {
  it('opt-in 命中：run_workflow + 散文原语 web_read_image 同轮挂载，system 含编排 prompt', async () => {
    const gw = gateway();
    await make('chat', gw, HYBRID).send('分析这篇文章');
    const req = firstRequest(gw);
    const names = (req.tools ?? []).map((t) => t.name);
    expect(names).toContain('run_workflow');
    expect(names).toContain('web_read_image');
    const wfTool = (req.tools ?? []).find((t) => t.name === 'run_workflow');
    expect(wfTool?.description).toContain('user.hybrid');
    const system = req.messages[0]!.content;
    expect(system).toContain('本轮可用技能');
    expect(system).toContain('先 run_workflow 拿清单，再逐张 web_read_image 看图并做分析输出');
  });

  it('未 opt-in 命中：run_workflow 仍挂（既有阶段二行为），但 system 不含整段 prompt', async () => {
    const gw = gateway();
    const plain: SkillRecipe = { ...HYBRID, workflowPromptInChat: undefined };
    // exactOptionalPropertyTypes：用 delete 造真正的「未写该字段」
    const raw = { ...plain } as Record<string, unknown>;
    delete raw['workflowPromptInChat'];
    await make('chat', gw, raw as unknown as SkillRecipe).send('分析这篇文章');
    const req = firstRequest(gw);
    expect((req.tools ?? []).map((t) => t.name)).toContain('run_workflow');
    expect(req.messages[0]!.content).not.toContain('先 run_workflow 拿清单');
    expect(req.messages[0]!.content).not.toContain('本轮可用技能');
  });

  it('dev 角色不预加载技能路由；help(skill) 后才开放 workflow 工具', async () => {
    const gw = gateway();
    gw.execute.mockResolvedValueOnce({
      text: '', truncated: false,
      toolCalls: [{ id: 'help-skill', name: 'help', arguments: '{\"module\":\"skill\"}' }],
    });
    await make('dev', gw, HYBRID).send('验收一下');
    const first = firstRequest(gw);
    expect((first.tools ?? []).map((t) => t.name)).toEqual(['help']);
    expect(first.messages[0]!.content).not.toContain('先 run_workflow 拿清单');
    const second = gw.execute.mock.calls[1]![0] as { tools?: Array<{ name: string }> };
    expect((second.tools ?? []).map((t) => t.name)).toContain('run_workflow');
  });
});
