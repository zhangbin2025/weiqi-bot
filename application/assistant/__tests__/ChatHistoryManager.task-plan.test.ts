import { describe, it, expect } from 'vitest';
import { ChatHistoryManager, type ChatSessionData } from '../ChatHistoryManager';

function makeManager() {
  const store = new Map<string, { id: string; category: string; key: string; data: Record<string, unknown> }>();
  const api = {
    async addFavorite(category: string, key: string, data: Record<string, unknown>): Promise<string> {
      const id = `fav:${category}:${key}`;
      const previous = store.get(`${category}:${key}`);
      store.set(`${category}:${key}`, { id, category, key, data: { ...(previous?.data ?? {}), ...data } });
      return id;
    },
    async getFavorite(category: string, key: string) { return store.get(`${category}:${key}`) ?? null; },
    async getFavorites({ category }: { category: string }) { return [...store.values()].filter((item) => item.category === category); },
    async updateNote() {}, async removeFavorite() {}, async clear() {}, async count() { return store.size; },
  };
  return { history: new ChatHistoryManager(api as never, 'task-plan-test'), store };
}

const draft = {
  title: '实现一个功能', objective: '完成并验证功能', analysis: '先梳理，再实现',
  steps: [{ id: 'inspect', description: '检查现有实现', files: ['src/a.ts'] }, { id: 'implement', description: '实施修改' }],
  verification: ['运行单测'],
};

describe('全局单例 Task 生命周期', () => {
  it('新任务替换唯一当前任务，旧聊天记录保留且不建立任务历史', async () => {
    const { history } = makeManager();
    const firstSession = await history.createSession('会话一');
    await history.addMessage({ role: 'user', content: '旧任务的聊天记录' });
    const first = await history.saveTaskPlan(draft);
    expect(first.status).toBe('running');

    await history.createSession('会话二');
    const second = await history.saveTaskPlan({ ...draft, title: '新任务' });
    expect(second.id).not.toBe(first.id);
    expect(second.status).toBe('running');
    expect((await history.getCurrentTaskPlan())?.id).toBe(second.id);
    expect(await history.getCurrentTaskExecutionTrace()).toEqual([]);
    const oldSession = (await history.getAllSessions()).find((item) => item.sessionId === firstSession);
    expect(oldSession?.data.messages.map((message) => message.content)).toEqual(['旧任务的聊天记录']);
    expect(oldSession?.data).not.toHaveProperty('taskPlan');
  });

  it('不同会话共享同一个任务，执行记录与步骤状态也共享', async () => {
    const { history } = makeManager();
    await history.createSession('会话一');
    const plan = await history.saveTaskPlan(draft);
    await history.appendTaskExecutionEvent({ planId: plan.id, toolName: 'file_read', success: true, detail: '读取文件' });
    await history.updateCurrentTaskPlanStep('inspect', 'completed', '检查完毕');

    await history.createSession('会话二');
    expect((await history.getCurrentTaskPlan())?.steps[0]?.status).toBe('completed');
    expect(await history.getCurrentTaskExecutionTrace()).toHaveLength(1);
    await history.updateCurrentTaskPlanStep('implement', 'completed', '修改完成');
    expect((await history.getCurrentTaskPlan())?.status).toBe('completed');
  });

  it('支持数字步骤序号，已完成任务不能再更新步骤', async () => {
    const { history } = makeManager();
    await history.createSession();
    const plan = await history.saveTaskPlan({ title: '数字序号兼容', objective: '验证步骤序号', steps: [{ description: '第一步' }, { description: '第二步' }] });
    const updated = await history.updateCurrentTaskPlanStep('1', 'completed', '第一步完成');
    expect(updated?.steps.map((step) => step.status)).toEqual(['completed', 'pending']);
    expect(updated?.steps[0]?.result).toBe('第一步完成');
    await history.setCurrentTaskPlanStatus('completed');
    expect(await history.updateCurrentTaskPlanStep('2', 'completed')).toBeNull();
    expect((await history.getCurrentTaskPlan())?.id).toBe(plan.id);
  });

  it('替换任务后，旧任务的迟到执行记录不会写入新任务', async () => {
    const { history } = makeManager();
    await history.createSession();
    const old = await history.saveTaskPlan(draft);
    const current = await history.saveTaskPlan({ ...draft, title: '替换任务' });
    await history.appendTaskExecutionEvent({ planId: old.id, toolName: 'remote_command_start', success: true, detail: '迟到的旧任务结果' });
    expect((await history.getCurrentTaskPlan())?.id).toBe(current.id);
    expect(await history.getCurrentTaskExecutionTrace()).toEqual([]);
  });
});
