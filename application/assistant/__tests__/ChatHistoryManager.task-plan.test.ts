import { describe, it, expect } from 'vitest';
import { ChatHistoryManager, type ChatSessionData } from '../ChatHistoryManager';

function makeManager() {
  const store = new Map<string, { id: string; category: string; key: string; data: ChatSessionData }>();
  const api = {
    async addFavorite(category: string, key: string, data: ChatSessionData): Promise<string> {
      const id = `fav:${key}`;
      const previous = store.get(key);
      store.set(key, { id, category, key, data: { ...(previous?.data ?? {}), ...data } });
      return id;
    },
    async getFavorite(_category: string, key: string) { return store.get(key) ?? null; },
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

describe('ChatHistoryManager task plan persistence', () => {
  it('计划独立于聊天消息保存，修改形成新版本并回到待确认', async () => {
    const { history } = makeManager();
    const id = await history.createSession();
    await history.setCurrentSessionRole('chat');
    const first = await history.saveTaskPlan(draft);
    expect(first.status).toBe('proposed');
    await history.setCurrentSessionTitle('方案讨论');
    await history.addMessage({ role: 'user', content: '讨论方案' });
    await history.setCurrentTaskPlanStatus('approved');
    const second = await history.saveTaskPlan({ ...draft, title: '更新后的功能' });
    expect(second.id).toBe(first.id);
    expect(second.version).toBe(2);
    expect(second.status).toBe('proposed');
    const sessions = await history.getAllSessions();
    const saved = sessions.find((session) => session.sessionId === id)!;
    expect(saved.data.messages).toHaveLength(1);
    expect(saved.data.taskPlan?.title).toBe('更新后的功能');
    expect(saved.data.taskPlanHistory?.map((plan) => plan.version)).toEqual([1]);
  });

  it('执行记录持久化，完成所有步骤后计划自动完成', async () => {
    const { history } = makeManager();
    await history.createSession();
    const plan = await history.saveTaskPlan(draft);
    await history.setCurrentTaskPlanStatus('approved');
    await history.appendTaskExecutionEvent({ planId: plan.id, toolName: 'file_read', success: true, detail: '读取文件' });
    await history.updateCurrentTaskPlanStep('inspect', 'completed', '检查完毕');
    expect((await history.getCurrentTaskPlan())?.status).toBe('in_progress');
    await history.updateCurrentTaskPlanStep('implement', 'completed', '修改完成');
    expect((await history.getCurrentTaskPlan())?.status).toBe('completed');
    expect(await history.getCurrentTaskExecutionTrace()).toHaveLength(1);
  });

  it('步骤更新兼容模型传入的数字序号', async () => {
    const { history } = makeManager();
    await history.createSession();
    const plan = await history.saveTaskPlan({
      title: '数字序号兼容', objective: '验证步骤序号',
      steps: [{ description: '第一步' }, { description: '第二步' }],
    });
    await history.setCurrentTaskPlanStatus('approved');

    expect(plan.steps.map((step) => step.id)).toEqual(['step-1', 'step-2']);
    const updated = await history.updateCurrentTaskPlanStep('1', 'completed', '第一步完成');
    expect(updated?.steps.map((step) => step.status)).toEqual(['completed', 'pending']);
    expect(updated?.steps[0]?.result).toBe('第一步完成');
    await expect(history.updateCurrentTaskPlanStep('missing', 'completed'))
      .rejects.toThrow('1=`step-1`、2=`step-2`');
  });

  it('新会话只接续同角色的已确认任务，不复制旧聊天记录', async () => {
    const { history } = makeManager();
    const previous = await history.createSession('旧会话');
    await history.setCurrentSessionRole('chat');
    await history.addMessage({ role: 'user', content: '之前讨论的完整对话' });
    const plan = await history.saveTaskPlan(draft);
    await history.setCurrentTaskPlanStatus('approved');
    await history.appendTaskExecutionEvent({ planId: plan.id, toolName: 'file_read', success: true, detail: '已检查文件' });

    const next = await history.createSession('新会话');
    await history.setCurrentSessionRole('chat');
    const continued = await history.continueLatestTaskFromPreviousSession();
    expect(continued?.id).toBe(plan.id);
    expect(continued?.continuedFromSessionId).toBe(previous);
    expect(history.getMessages()).toHaveLength(0);
    expect(await history.getCurrentTaskExecutionTrace()).toHaveLength(1);
    const all = await history.getAllSessions();
    expect(all.find((session) => session.sessionId === next)?.data.continuedFromSessionId).toBe(previous);
    expect(all.find((session) => session.sessionId === previous)?.data.messages).toHaveLength(1);
    expect(all.find((session) => session.sessionId === previous)?.data.taskPlan?.status).toBe('continued');
    expect(all.find((session) => session.sessionId === next)?.data.messages).toHaveLength(0);
  });

  it('不同角色的任务不会被接续', async () => {
    const { history } = makeManager();
    await history.createSession('开发');
    await history.setCurrentSessionRole('skill-dev');
    await history.saveTaskPlan(draft);
    await history.setCurrentTaskPlanStatus('approved');
    await history.createSession('闲聊');
    await history.setCurrentSessionRole('chat');
    expect(await history.continueLatestTaskFromPreviousSession()).toBeNull();
  });

  it('异步执行期间切换会话，任务计划与执行记录仍写回原会话', async () => {
    const { history } = makeManager();
    const original = await history.createSession('原会话');
    await history.setCurrentSessionRole('chat');
    const plan = await history.saveTaskPlan(draft, original);

    const other = await history.createSession('另一个会话');
    await history.setCurrentSessionRole('chat');
    await history.setCurrentTaskPlanStatus('approved', original);
    await history.addMessage({ role: 'assistant', content: '后台任务完成一项检查' }, original);
    await history.setCurrentSessionTitle('原会话更新标题', original);
    await history.appendTaskExecutionEvent({
      planId: plan.id, toolName: 'file_write', success: true, detail: '写入完成',
    }, original);
    await history.updateCurrentTaskPlanStep('inspect', 'completed', '检查完成', original);

    const sessions = await history.getAllSessions();
    const originalData = sessions.find((session) => session.sessionId === original)?.data;
    const otherData = sessions.find((session) => session.sessionId === other)?.data;
    expect(originalData?.taskPlan?.status).toBe('in_progress');
    expect(originalData?.taskExecutionTrace).toHaveLength(1);
    expect(originalData?.title).toBe('原会话更新标题');
    expect((await history.getSessionMessages(original)).map((message) => message.content)).toEqual(['后台任务完成一项检查']);
    expect(otherData?.taskPlan).toBeUndefined();
    expect(otherData?.taskExecutionTrace).toBeUndefined();
  });

});
