/**
 * 开发角色默认隔离技能能力；只有 help(skill) 后才开放 skill_write / run_workflow。
 * 同时确保开发小程序时不加载在线技能目录、不执行技能路由。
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
import type { ToolKit } from '../ToolLoop';

const WF_SKILL: SkillRecipe = {
  schemaVersion: 1,
  id: 'user.demo.workflow',
  version: 3,
  name: '演示工作流',
  summary: '一步 echo 的调试用例',
  primitives: [],
  prompt: '展示说明，不进 model system',
  workflow: { steps: [{ id: 'only', call: 'echo', yield: true }] },
  inputs: [{ name: 'text', type: 'string', required: true }],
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
    clearMessages: vi.fn(),
    showTyping: vi.fn(),
    hideTyping: vi.fn(),
    showCountdownJump: vi.fn(),
    renderPluginTrace: vi.fn().mockResolvedValue(undefined),
    beginPluginTrace: vi.fn().mockReturnValue(true),
    appendPluginTraceStep: vi.fn(),
    finishPluginTrace: vi.fn(),
  } as unknown as IMessageRenderer;
}

function devKit(): SkillDevKit {
  return {
    tools: [
      { name: 'skill_list', description: 'list', parameters: { type: 'object' } },
      { name: 'skill_write', description: 'write', parameters: { type: 'object' } },
    ],
    executors: {
      skill_list: async () => ({ observation: '空', ok: true, detail: 'list' }),
      skill_write: async () => ({ observation: '已保存', ok: true, detail: 'write' }),
    },
    systemSuffix: '【技能开发能力】测试片段',
  };
}

function operatorRegistry(): OperatorRegistry {
  // 空算子表即可：本组测试只验「工具是否挂载 + schema 是否列出配方」，
  // 不真跑 runner（跑起来由 16:36 的 debug 分支测试覆盖）。
  const specs = new Map<string, OperatorSpec>();
  return {
    specs,
    get: (name: string) => specs.get(name),
    run: async () => ({ value: null }),
  };
}

function make(
  roleId: ChatRoleId, gw: ReturnType<typeof gateway>,
  recipes: readonly SkillRecipe[] = [WF_SKILL],
  pluginToolKit?: ToolKit,
) {
  const skills = {
    loadSkills: vi.fn(async () => [...recipes]),
    primitives: createSkillRegistry(createBasicPrimitives(webDeps)),
    devKit: devKit(),
    routeSkills: vi.fn(async () => []),
  };
  return {
    useCase: new ChatUseCase(
      gw, history(), renderer(), pluginToolKit, () => roleId, webDeps, skills,
      undefined, operatorRegistry(),
    ),
    skills,
  };
}

function firstTools(gw: ReturnType<typeof gateway>): string[] {
  const req = gw.execute.mock.calls[0]![0] as { tools?: Array<{ name: string }> };
  return (req.tools ?? []).map((t) => t.name);
}

function firstSystem(gw: ReturnType<typeof gateway>): string {
  const req = gw.execute.mock.calls[0]![0] as {
    messages: Array<{ role: string; content: string }>;
  };
  return req.messages[0]!.content;
}

describe('开发角色模块隔离', () => {
  it('dev 角色默认不开放技能工具或工作流工具，也不加载技能目录/运行技能路由', async () => {
    const gw = gateway();
    const { useCase, skills } = make('dev', gw);
    await useCase.send('开发一个小程序');

    const names = firstTools(gw);
    expect(names).toEqual(['help']);
    expect(names).not.toContain('skill_list');
    expect(names).not.toContain('skill_write');
    expect(names).not.toContain('run_workflow');
    expect(names).not.toContain('web_fetch');
    expect(names).not.toContain('web_cache_read');
    expect(skills.loadSkills).not.toHaveBeenCalled();
    expect(skills.routeSkills).not.toHaveBeenCalled();
    expect(firstSystem(gw)).not.toContain('【技能开发能力】测试片段');
    expect(firstSystem(gw)).not.toContain('任务相关操作先调用 help(module="task")');
    expect(firstSystem(gw)).not.toContain('记忆由用户控制，不得自动读取');
  });

  it('只有显式 help(skill) 后才开放技能和工作流工具', async () => {
    const gw = gateway();
    gw.execute
      .mockResolvedValueOnce({
        text: '',
        toolCalls: [{ id: 'help-1', name: 'help', arguments: JSON.stringify({ module: 'skill' }) }],
        truncated: false,
      })
      .mockResolvedValueOnce({ text: '技能模块已打开', truncated: false });
    const { useCase, skills } = make('dev', gw);
    await useCase.send('进入技能开发模块');

    const first = firstTools(gw);
    expect(first).not.toContain('skill_write');
    expect(first).not.toContain('run_workflow');
    const secondRequest = gw.execute.mock.calls[1]![0] as { tools?: Array<{ name: string }> };
    const second = (secondRequest.tools ?? []).map((tool) => tool.name);
    expect(second).toContain('skill_list');
    expect(second).toContain('skill_write');
    expect(second).toContain('run_workflow');
    expect(second).toContain('workflow_result_read');
    expect(skills.loadSkills).not.toHaveBeenCalled();
    expect(skills.routeSkills).not.toHaveBeenCalled();
  });

  it('小程序工具只在 help(mini-app) 后开放，不夹带技能/插件/网页工具', async () => {
    const gw = gateway();
    const miniAppSave = { name: 'miniapp_save', description: 'save', parameters: { type: 'object' } };
    const miniAppKit: ToolKit = {
      tools: [],
      executors: {
        miniapp_save: async () => ({ observation: 'saved', ok: true, detail: 'saved' }),
      },
      helpModules: {
        'mini-app': { content: '小程序开发规则', tools: [miniAppSave] },
      },
    };
    gw.execute
      .mockResolvedValueOnce({
        text: '',
        toolCalls: [{ id: 'help-miniapp', name: 'help', arguments: JSON.stringify({ module: 'mini-app' }) }],
        truncated: false,
      })
      .mockResolvedValueOnce({ text: '小程序模块已打开', truncated: false });
    const { useCase, skills } = make('dev', gw, [WF_SKILL], miniAppKit);
    await useCase.send('开发一个小程序');

    const first = firstTools(gw);
    expect(first).toEqual(['help']);
    expect(first).not.toContain('miniapp_save');
    expect(first).not.toContain('skill_write');
    expect(first).not.toContain('plugin_write');
    expect(first).not.toContain('run_workflow');
    expect(first).not.toContain('web_fetch');
    const secondRequest = gw.execute.mock.calls[1]![0] as { tools?: Array<{ name: string }> };
    const second = (secondRequest.tools ?? []).map((tool) => tool.name);
    expect(second).toContain('miniapp_save');
    expect(second).not.toContain('skill_write');
    expect(second).not.toContain('plugin_write');
    expect(second).not.toContain('run_workflow');
    expect(second).not.toContain('web_fetch');
    expect(firstSystem(gw)).not.toContain('任务相关操作先调用 help(module="task")');
    expect(firstSystem(gw)).not.toContain('记忆由用户控制，不得自动读取');
    expect(skills.loadSkills).not.toHaveBeenCalled();
    expect(skills.routeSkills).not.toHaveBeenCalled();
  });

  it('只有显式 help(web) 后才开放网页查阅工具', async () => {
    const gw = gateway();
    gw.execute
      .mockResolvedValueOnce({
        text: '',
        toolCalls: [{ id: 'help-web', name: 'help', arguments: JSON.stringify({ module: 'web' }) }],
        truncated: false,
      })
      .mockResolvedValueOnce({ text: '网页资料已读取', truncated: false });
    const { useCase } = make('dev', gw);
    await useCase.send('请查看我提供的网页资料');

    expect(firstTools(gw)).not.toContain('web_fetch');
    const secondRequest = gw.execute.mock.calls[1]![0] as { tools?: Array<{ name: string }> };
    const second = (secondRequest.tools ?? []).map((tool) => tool.name);
    expect(second).toContain('web_fetch');
    expect(second).toContain('web_cache_read');
  });

  it('dev 角色即使本地没有技能，也不加载目录或开放工作流', async () => {
    const gw = gateway();
    const { useCase, skills } = make('dev', gw, []);
    await useCase.send('开发一个小程序');

    expect(firstTools(gw)).not.toContain('run_workflow');
    expect(skills.loadSkills).not.toHaveBeenCalled();
    expect(skills.routeSkills).not.toHaveBeenCalled();
  });

  it('chat 角色 + 零本地配方：逐字不挂 run_workflow', async () => {
    const gw = gateway();
    const h = make('chat', gw, []);
    await h.useCase.send('随便聊聊');

    expect(firstTools(gw)).not.toContain('run_workflow');
  });

  it('chat 角色 + 路由未命中：逐字不挂 run_workflow（零额外 token）', async () => {
    const gw = gateway();
    await make('chat', gw).useCase.send('你好');
    expect(firstTools(gw)).not.toContain('run_workflow');
    expect(firstTools(gw)).not.toContain('skill_write');
  });
});
