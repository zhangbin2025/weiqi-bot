/** @vitest-environment jsdom */
/**
 * 技能依赖插件确认流程。
 *
 * 依赖闸门已从 ChatPage 拆到 SkillPluginInstallCoordinator，
 * 本文件直接测试协调器和真实确认弹框，不再依赖已移除的 ChatPage 私有方法。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SkillRecipe } from '../../../../../application/skill/SkillTypes';
import type {
  SkillPluginAction, SkillPluginInstaller, SkillPluginPlan,
} from '../../../../../services/skill-catalog/SkillCatalogService';
import {
  confirmSkillPluginInstall, type SkillPluginInstallCoordinatorDeps,
} from '../chat-page/SkillPluginInstallCoordinator';
import { openSkillPluginConfirmDialog } from '../chat-page/SkillPluginConfirmDialog';

const recipe: SkillRecipe = {
  schemaVersion: 1,
  id: 'circle.foxwq',
  version: 2,
  name: '弈友圈',
  summary: '弈友圈技能',
  primitives: [],
  prompt: '使用弈友圈插件',
  workflow: { steps: [{ id: 'fetch', call: 'foxwq.fetchBatch' }] },
};

function action(overrides: Partial<SkillPluginAction> = {}): SkillPluginAction {
  return {
    resourceId: 'workflow-operator.circle',
    slug: 'circle',
    name: '弈友圈关系算子',
    kind: 'install',
    ...overrides,
  };
}

function plan(overrides: Partial<SkillPluginPlan> = {}): SkillPluginPlan {
  return {
    resourceIds: ['workflow-operator.circle'],
    actions: [action()],
    blockers: [],
    installEntries: new Map(),
    ...overrides,
  };
}

function createAction(label: string, onClick: () => void, extraClass?: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  if (extraClass) button.className = extraClass;
  button.addEventListener('click', onClick);
  return button;
}

async function confirmDialog(): Promise<void> {
  await vi.waitFor(() => {
    expect(document.getElementById('skillPluginConfirmOverlay')).not.toBeNull();
  });
  const overlay = document.getElementById('skillPluginConfirmOverlay')!;
  const confirm = Array.from(overlay.querySelectorAll('button'))
    .find((item) => item.textContent === '确认安装（技能 + 依赖插件）');
  if (!confirm) throw new Error('确认弹框缺少确认按钮');
  confirm.click();
}

function deps(overrides: Partial<SkillPluginInstallCoordinatorDeps> = {}) {
  const installer = {
    plan: vi.fn(async () => plan()),
    apply: vi.fn(async () => ({
      ok: true,
      message: '依赖插件处理完成',
      installed: ['弈友圈关系算子'],
      enabled: ['弈友圈关系算子'],
      failures: [],
    })),
  };
  const value: SkillPluginInstallCoordinatorDeps = {
    getInstaller: () => installer as unknown as SkillPluginInstaller,
    createAction,
    setFlash: vi.fn(),
    refreshOperatorRegistry: vi.fn(async () => {}),
    refreshPluginPanel: vi.fn(async () => {}),
    isPluginPanelOpen: () => true,
    ...overrides,
  };
  return { value, installer };
}

describe('confirmSkillPluginInstall：依赖插件闸门', () => {
  it('没有插件依赖时直接放行；没有 installer 也不阻断无依赖技能', async () => {
    const noDependencies: SkillRecipe = {
      schemaVersion: 1, id: 'simple.note', version: 1,
      name: '简单技能', summary: '无插件依赖', primitives: [], prompt: '执行简单任务',
    };
    const missing = deps({ getInstaller: () => undefined });
    await expect(confirmSkillPluginInstall(noDependencies, missing.value))
      .resolves.toEqual({ proceed: true });
    expect(missing.installer.plan).not.toHaveBeenCalled();
  });

  it('技能有依赖但插件系统未就绪时阻断安装', async () => {
    const setFlash = vi.fn();
    const setup = deps({ getInstaller: () => undefined, setFlash });
    await expect(confirmSkillPluginInstall(recipe, setup.value))
      .resolves.toEqual({ proceed: false });
    expect(setFlash).toHaveBeenCalledWith({
      text: expect.stringContaining('插件系统未就绪'),
      error: true,
    });
  });

  it('依赖计划存在 blockers 时不弹确认、不执行 apply', async () => {
    const setup = deps();
    setup.installer.plan.mockResolvedValue(plan({
      blockers: ['在线插件源里找不到依赖插件 workflow-operator.circle'],
    }));
    await expect(confirmSkillPluginInstall(recipe, setup.value))
      .resolves.toEqual({ proceed: false });
    expect(setup.installer.apply).not.toHaveBeenCalled();
    expect(setup.value.setFlash).toHaveBeenCalledWith({
      text: expect.stringContaining('找不到依赖插件'),
      error: true,
    });
  });

  it('plan 失败时阻断安装并显示错误', async () => {
    const setup = deps();
    setup.installer.plan.mockRejectedValue(new Error('catalog unavailable'));
    await expect(confirmSkillPluginInstall(recipe, setup.value))
      .resolves.toEqual({ proceed: false });
    expect(setup.installer.apply).not.toHaveBeenCalled();
    expect(setup.value.setFlash).toHaveBeenCalledWith({
      text: expect.stringContaining('catalog unavailable'),
      error: true,
    });
  });

  it('用户取消确认时不执行 apply，也不刷新算子表', async () => {
    const setup = deps();
    const pending = confirmSkillPluginInstall(recipe, setup.value);
    await vi.waitFor(() => {
      expect(document.getElementById('skillPluginConfirmOverlay')).not.toBeNull();
    });
    const overlay = document.getElementById('skillPluginConfirmOverlay')!;
    const cancel = Array.from(overlay.querySelectorAll('button'))
      .find((item) => item.textContent === '放弃安装技能');
    if (!cancel) throw new Error('确认弹框缺少取消按钮');
    cancel.click();
    await expect(pending).resolves.toEqual({ proceed: false });
    expect(setup.installer.apply).not.toHaveBeenCalled();
    expect(setup.value.refreshOperatorRegistry).not.toHaveBeenCalled();
  });

  it('确认后 apply；启用插件才刷新算子表，面板打开时刷新插件面板', async () => {
    const setup = deps();
    const pending = confirmSkillPluginInstall(recipe, setup.value);
    await confirmDialog();
    const result = await pending;
    expect(result).toEqual({ proceed: true, note: '依赖插件处理完成' });
    expect(setup.installer.plan).toHaveBeenCalledWith(recipe);
    expect(setup.installer.apply).toHaveBeenCalledTimes(1);
    expect(setup.value.refreshOperatorRegistry).toHaveBeenCalledTimes(1);
    expect(setup.value.refreshPluginPanel).toHaveBeenCalledTimes(1);
  });

  it('依赖操作成功但没有启用插件时不刷新算子表；插件面板关闭时不刷新面板', async () => {
    const setup = deps({
      isPluginPanelOpen: () => false,
    });
    setup.installer.apply.mockResolvedValue({
      ok: true, message: '依赖已安装', installed: ['插件'], enabled: [], failures: [],
    });
    const pending = confirmSkillPluginInstall(recipe, setup.value);
    await confirmDialog();
    await expect(pending).resolves.toEqual({ proceed: true, note: '依赖已安装' });
    expect(setup.value.refreshOperatorRegistry).not.toHaveBeenCalled();
    expect(setup.value.refreshPluginPanel).not.toHaveBeenCalled();
  });

  it('apply 失败时阻断技能安装', async () => {
    const setup = deps();
    setup.installer.apply.mockResolvedValue({
      ok: false, message: '依赖插件处理失败', installed: [], enabled: [], failures: ['bad'],
    });
    const pending = confirmSkillPluginInstall(recipe, setup.value);
    await confirmDialog();
    await expect(pending).resolves.toEqual({ proceed: false });
    expect(setup.value.setFlash).toHaveBeenCalledWith({
      text: expect.stringContaining('已放弃安装技能'),
      error: true,
    });
  });
});

describe('openSkillPluginConfirmDialog：真实 DOM 交互', () => {
  beforeEach(() => { document.body.replaceChildren(); });

  function open(actions: SkillPluginAction[] = [action()]) {
    const promise = openSkillPluginConfirmDialog('弈友圈', actions, createAction);
    const overlay = document.getElementById('skillPluginConfirmOverlay');
    if (!overlay) throw new Error('确认弹框未创建');
    return { promise, overlay };
  }

  function button(overlay: HTMLElement, label: string): HTMLButtonElement {
    const found = Array.from(overlay.querySelectorAll('button'))
      .find((item) => item.textContent === label);
    if (!found) throw new Error(`弹框里找不到「${label}」按钮`);
    return found;
  }

  it('列出插件动作，动态文本按纯文本渲染', async () => {
    const special = '<img src=x onerror=alert(1)>';
    const { promise, overlay } = open([action({ name: special })]);
    expect(overlay.querySelector('img')).toBeNull();
    expect(overlay.textContent).toContain(special);
    expect(overlay.textContent).toContain('安装并启用');
    button(overlay, '放弃安装技能').click();
    await expect(promise).resolves.toBe(false);
    expect(document.getElementById('skillPluginConfirmOverlay')).toBeNull();
  });

  it('确认返回 true；取消、遮罩和 Esc 返回 false 并关闭弹框', async () => {
    {
      const { promise, overlay } = open();
      button(overlay, '确认安装（技能 + 依赖插件）').click();
      await expect(promise).resolves.toBe(true);
    }
    {
      const { promise, overlay } = open();
      button(overlay, '放弃安装技能').click();
      await expect(promise).resolves.toBe(false);
    }
    {
      const { promise, overlay } = open();
      overlay.click();
      await expect(promise).resolves.toBe(false);
    }
    {
      const { promise } = open();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await expect(promise).resolves.toBe(false);
    }
    expect(document.getElementById('skillPluginConfirmOverlay')).toBeNull();
  });
});
