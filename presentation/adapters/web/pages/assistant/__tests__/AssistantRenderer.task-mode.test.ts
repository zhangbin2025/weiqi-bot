import { describe, it, expect, beforeEach } from 'vitest';
import { AssistantRenderer } from '../AssistantRenderer';

describe('AssistantRenderer 任务模式升级状态', () => {
  let renderer: AssistantRenderer;

  beforeEach(() => {
    document.body.innerHTML = '<div id="chatContainer"></div>';
    Element.prototype.scrollIntoView = () => undefined;
    renderer = new AssistantRenderer();
  });

  it('恢复当前任务时，升级按钮直接显示已升级勾号', () => {
    renderer.beginPluginTrace('访问过程', () => undefined);
    const button = document.querySelector<HTMLButtonElement>('.plugin-trace__upgrade')!;
    expect(button.textContent).toBe('↗');

    renderer.appendPluginTraceStep({
      source: 'plugin',
      attempt: 1,
      phase: 'observe',
      ok: true,
      detail: '已经处于任务模式，正在恢复当前任务',
    });

    expect(button.textContent).toBe('✓');
    expect(button.title).toBe('当前已是任务模式');
    expect(button.disabled).toBe(true);
  });
});
