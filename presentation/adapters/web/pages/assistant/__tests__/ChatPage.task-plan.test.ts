import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatPage } from '../ChatPage';

const plan = {
  id: 'task-1', version: 1, title: '实施功能', objective: '完成改造', analysis: '',
  steps: [{ id: 'step-1', description: '修改代码', status: 'pending' as const }],
  verification: ['运行测试'], status: 'proposed' as const, createdAt: 1, updatedAt: 1,
};

function makePage() {
  document.body.innerHTML = `
    <div id="chatContainer">
      <div class="message assistant"><div class="message-body"><p>这是计划说明</p></div></div>
    </div>
    <textarea id="userInput"></textarea>
  `;
  const page = Object.create(ChatPage.prototype) as ChatPage & {
    history: { getCurrentTaskPlan: ReturnType<typeof vi.fn> };
    handleSend: ReturnType<typeof vi.fn>;
    renderTaskPlanActions: () => Promise<void>;
  };
  page.history = { getCurrentTaskPlan: vi.fn(async () => plan) };
  page.handleSend = vi.fn(async () => undefined);
  return page;
}

describe('ChatPage task plan confirmation actions', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('待确认计划显示确认和取消按钮，并通过自然语言入口提交', async () => {
    const page = makePage();
    await page.renderTaskPlanActions();
    expect(document.querySelector('.task-plan-actions__label')?.textContent).toContain('实施功能');

    (document.querySelector('.task-plan-actions__confirm') as HTMLButtonElement).click();
    expect((document.getElementById('userInput') as HTMLTextAreaElement).value).toBe('确认执行');
    expect(page.handleSend).toHaveBeenCalledTimes(1);

    (document.querySelector('.task-plan-actions__cancel') as HTMLButtonElement).click();
    expect((document.getElementById('userInput') as HTMLTextAreaElement).value).toBe('取消计划');
    expect(page.handleSend).toHaveBeenCalledTimes(2);
  });

  it('刷新动作时先移除旧按钮；非待确认计划不显示按钮', async () => {
    const page = makePage();
    await page.renderTaskPlanActions();
    await page.renderTaskPlanActions();
    expect(document.querySelectorAll('.task-plan-actions')).toHaveLength(1);
    page.history.getCurrentTaskPlan.mockResolvedValue({ ...plan, status: 'in_progress' });
    await page.renderTaskPlanActions();
    expect(document.querySelector('.task-plan-actions')).toBeNull();
  });
});
