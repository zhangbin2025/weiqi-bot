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
    async updateNote() {}, async removeFavorite(id: string) { for (const [key, value] of store) if (value.id === id) store.delete(key); }, async clear() {}, async count() { return store.size; },
  };
  return { history: new ChatHistoryManager(api as never, 'task-plan-test'), store };
}

const draft = {
  title: '实现一个功能', objective: '完成并验证功能', analysis: '先梳理，再实现',
  steps: [{ id: 'inspect', description: '检查现有实现', files: ['src/a.ts'] }, { id: 'implement', description: '实施修改' }],
  verification: ['运行单测'],
};

describe('任务记录与在线单例', () => {
  it('新任务保留旧任务记录，旧聊天记录也保持不变', async () => {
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
    expect((await history.getTaskPlan(first.id))?.status).toBe('pending');
    expect((await history.getAllTaskPlans()).map((plan) => plan.id)).toEqual(expect.arrayContaining([first.id, second.id]));
    expect(await history.getCurrentTaskExecutionTrace()).toEqual([]);
    const oldSession = (await history.getAllSessions()).find((item) => item.sessionId === firstSession);
    expect(oldSession?.data.messages.map((message) => message.content)).toEqual(['旧任务的聊天记录']);
    expect(oldSession?.data).not.toHaveProperty('taskPlan');
  });

  it('任务记录与执行记录跨会话保留', async () => {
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

  it('任务步骤、状态和执行记录更新必须属于调用方会话', async () => {
    const { history } = makeManager();
    const firstSession = await history.createSession('会话一');
    const firstTask = await history.saveTaskPlan(draft, firstSession);
    const secondSession = await history.createSession('会话二');
    const secondTask = await history.saveTaskPlan({ ...draft, title: '会话二任务' }, secondSession);

    // 会话一的迟到回调不能操作当前由会话二激活的任务。
    expect(await history.updateCurrentTaskPlanStep('inspect', 'completed', '越权更新', firstSession)).toBeNull();
    expect(await history.setCurrentTaskPlanStatus('failed', firstSession)).toBeNull();
    await history.appendTaskExecutionEvent({
      planId: secondTask.id, toolName: 'late_tool', success: true, detail: '来自会话一的迟到事件',
    }, firstSession);

    expect((await history.getTaskPlan(secondTask.id))?.status).toBe('running');
    expect((await history.getTaskPlan(secondTask.id))?.steps[0]?.status).toBe('pending');
    expect(await history.getTaskExecutionTrace(secondTask.id)).toEqual([]);
    expect(await history.getCurrentTaskExecutionTrace(firstSession)).toEqual([]);
    expect((await history.getTaskPlan(firstTask.id))?.status).toBe('pending');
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

  it('已完成任务不可重新激活、改状态、改步骤或追加执行记录', async () => {
    const { history } = makeManager();
    const sessionId = await history.createSession();
    const plan = await history.saveTaskPlan(draft, sessionId);
    await history.updateCurrentTaskPlanStep('inspect', 'completed', '检查完成');
    await history.updateCurrentTaskPlanStep('implement', 'completed', '实施完成');
    expect((await history.getTaskPlan(plan.id))?.status).toBe('completed');

    await expect(history.activateTask(plan.id, sessionId)).rejects.toThrow('已完成任务不能继续执行');
    await expect(history.setCurrentTaskPlanStatus('pending')).rejects.toThrow('已完成任务只读');
    await expect(history.setCurrentTaskPlanStatus('failed')).rejects.toThrow('已完成任务只读');
    expect(await history.updateCurrentTaskPlanStep('inspect', 'failed', '试图覆盖结果')).toBeNull();
    await history.appendTaskExecutionEvent({
      planId: plan.id, toolName: 'late_tool', success: true, detail: '迟到的执行结果',
    });

    const unchanged = await history.getTaskPlan(plan.id);
    expect(unchanged).toEqual(expect.objectContaining({
      status: 'completed',
      steps: expect.arrayContaining([
        expect.objectContaining({ id: 'inspect', status: 'completed', result: '检查完成' }),
        expect.objectContaining({ id: 'implement', status: 'completed', result: '实施完成' }),
      ]),
    }));
    expect(await history.getTaskExecutionTrace(plan.id)).toEqual([]);
  });

  it('新建任务不会修改此前已完成任务的档案', async () => {
    const { history } = makeManager();
    await history.createSession();
    const completed = await history.saveTaskPlan(draft);
    await history.updateCurrentTaskPlanStep('inspect', 'completed', '检查完成');
    await history.updateCurrentTaskPlanStep('implement', 'completed', '实施完成');
    const snapshot = await history.getTaskResource(completed.id);

    const next = await history.saveTaskPlan({ ...draft, title: '后续新任务' });
    expect(next.id).not.toBe(completed.id);
    expect(await history.getTaskResource(completed.id)).toEqual(snapshot);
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
  it('任务可以绑定到多个会话，解绑不删除任务记录', async () => {
    const { history } = makeManager();
    const firstSession = await history.createSession('会话一');
    const plan = await history.saveTaskPlan(draft, firstSession);
    const secondSession = await history.createSession('会话二');
    await history.bindTasksToSession(secondSession, [plan.id]);
    expect(await history.getSessionTaskIds(firstSession)).toContain(plan.id);
    expect(await history.getSessionTaskIds(secondSession)).toContain(plan.id);
    expect((await history.getSessionTaskPlans(secondSession)).map((item) => item.id)).toEqual([plan.id]);
    await history.unbindTaskFromSession(firstSession, plan.id);
    expect(await history.getSessionTaskIds(firstSession)).toEqual([]);
    expect(await history.getTaskPlan(plan.id)).not.toBeNull();
  });

  it('用户删除任务后清除会话绑定和在线指针', async () => {
    const { history } = makeManager();
    const sessionId = await history.createSession();
    const plan = await history.saveTaskPlan(draft, sessionId);
    await history.deleteTask(plan.id);
    expect(await history.getTaskPlan(plan.id)).toBeNull();
    expect(await history.getCurrentTaskPlan()).toBeNull();
    expect(await history.getSessionTaskIds(sessionId)).toEqual([]);
  });

  it('一个会话只绑定一个未完成任务，但可以同时绑定多个已完成任务', async () => {
    const { history } = makeManager();
    const sessionId = await history.createSession('任务会话');
    const completed = await history.saveTaskPlan(draft, sessionId);
    await history.setCurrentTaskPlanStatus('completed');
    const pending = await history.saveTaskPlan({ ...draft, title: '待执行任务' }, sessionId);
    expect(await history.getSessionTaskIds(sessionId)).toEqual([completed.id, pending.id]);

    const otherSession = await history.createSession('另一个会话');
    const replacement = await history.saveTaskPlan({ ...draft, title: '替换任务' }, otherSession);
    await history.bindTasksToSession(sessionId, [replacement.id]);
    expect(await history.getSessionTaskIds(sessionId)).toEqual([completed.id, replacement.id]);
    expect((await history.getTaskPlan(pending.id))?.status).toBe('pending');

    // 直接批量设置也必须遵守约束，按传入顺序保留第一个未完成任务。
    await history.setSessionTaskBindings(sessionId, [completed.id, pending.id, replacement.id]);
    expect(await history.getSessionTaskIds(sessionId)).toEqual([completed.id, pending.id]);
    const activated = await history.activateTask(pending.id, sessionId);
    expect(activated.id).toBe(pending.id);
    expect(activated.status).toBe('running');
    expect(await history.getSessionTaskIds(sessionId)).toEqual([completed.id, pending.id]);
  });

  it('首次读取时迁移旧版 current 单条任务，计划和执行记录都保留', async () => {
    const { history, store } = makeManager();
    const legacyPlan = {
      id: 'legacy-task', version: 1, title: '旧任务', objective: '保留旧数据', analysis: '',
      steps: [{ id: 'one', description: '旧步骤', status: 'pending' as const }],
      verification: [], status: 'running' as const, createdAt: 100, updatedAt: 100,
    };
    const event = { id: 'legacy-event', planId: legacyPlan.id, timestamp: 101, toolName: 'file_read', success: true, detail: '旧执行记录' };
    store.set('chat-active-task:current', {
      id: 'legacy-active', category: 'chat-active-task', key: 'current',
      data: { taskPlan: legacyPlan, taskExecutionTrace: [event] },
    });
    expect((await history.getAllTaskPlans()).map((plan) => plan.id)).toEqual(['legacy-task']);
    expect((await history.getCurrentTaskPlan())?.id).toBe('legacy-task');
    expect(await history.getCurrentTaskExecutionTrace()).toEqual([event]);
  });

});
