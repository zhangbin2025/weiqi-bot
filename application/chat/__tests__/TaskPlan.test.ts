import { describe, it, expect } from 'vitest';
import { buildTaskExecutionContext, isContinueTaskRequest, isExplicitTaskCancellation, isExplicitTaskConfirmation, isResumableTaskPlan } from '../TaskPlan';
import type { TaskPlan } from '../TaskPlan';

const plan: TaskPlan = {
  id: 'task-1', version: 1, title: '完成改造', objective: '实现需求', analysis: '按步骤处理',
  steps: [
    { id: 'a', description: '检查代码', status: 'completed', result: '检查完成' },
    { id: 'b', description: '修改代码', status: 'pending' },
  ],
  verification: ['运行测试'], status: 'in_progress', createdAt: 1, updatedAt: 2,
};

describe('task plan intent and handoff', () => {
  it.each(['确认执行', '我同意实施', '好的，开始做吧', '按这个方案执行', '开始实施吧'])('识别明确确认：%s', (value) => {
    expect(isExplicitTaskConfirmation(value)).toBe(true);
  });
  it.each(['好的', '知道了', '继续', '继续讨论一下'])('不把普通承接语当作执行确认：%s', (value) => {
    expect(isExplicitTaskConfirmation(value)).toBe(false);
  });
  it('识别任务取消且不把普通表达当作取消', () => {
    expect(isExplicitTaskCancellation('取消计划')).toBe(true);
    expect(isExplicitTaskCancellation('先不做了')).toBe(true);
    expect(isExplicitTaskCancellation('我们先讨论一下')).toBe(false);
  });
  it('识别新会话中的继续任务请求', () => {
    expect(isContinueTaskRequest('继续上次任务')).toBe(true);
    expect(isContinueTaskRequest('好的，恢复上次任务')).toBe(true);
    expect(isContinueTaskRequest('继续')).toBe(false);
  });
  it('执行上下文突出未完成步骤和历史执行记录', () => {
    const context = buildTaskExecutionContext(plan, [{
      id: 'e1', planId: plan.id, timestamp: 3, toolName: 'file_read', success: true, detail: '检查代码完成',
    }]);
    expect(context).toContain('[completed] stepId=`a` 检查代码');
    expect(context).toContain('[pending] stepId=`b` 修改代码');
    expect(context).toContain('file_read');
    expect(context).toContain('不得盲目重放');
  });
  it('已确认、执行中和失败任务允许显式恢复，待确认和完成任务不允许', () => {
    expect(isResumableTaskPlan(plan)).toBe(true);
    expect(isResumableTaskPlan({ ...plan, status: 'failed' })).toBe(true);
    expect(isResumableTaskPlan({ ...plan, status: 'proposed' })).toBe(false);
    expect(isResumableTaskPlan({ ...plan, status: 'completed' })).toBe(false);
  });
});
