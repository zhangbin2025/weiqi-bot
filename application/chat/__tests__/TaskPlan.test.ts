import { describe, it, expect } from 'vitest';
import { buildTaskExecutionContext, isResumableTaskPlan } from '../TaskPlan';
import type { TaskPlan } from '../TaskPlan';

const plan: TaskPlan = {
  id: 'task-1', version: 1, title: '完成改造', objective: '实现需求', analysis: '按步骤处理',
  steps: [
    { id: 'a', description: '检查代码', status: 'completed', result: '检查完成' },
    { id: 'b', description: '修改代码', status: 'pending' },
  ],
  verification: ['运行测试'], status: 'running', createdAt: 1, updatedAt: 2,
};

describe('Task 单例生命周期', () => {
  it('执行上下文包含目标、未完成步骤和执行记录', () => {
    const context = buildTaskExecutionContext(plan, [{
      id: 'e1', planId: plan.id, timestamp: 3, toolName: 'file_read', success: true, detail: '检查代码完成',
    }]);
    expect(context).toContain('当前唯一任务');
    expect(context).toContain('[completed] stepId=`a` 检查代码');
    expect(context).toContain('[pending] stepId=`b` 修改代码');
    expect(context).toContain('file_read');
    expect(context).toContain('不要重放已完成步骤');
  });

  it('只有运行中或失败的当前任务可以继续，完成或被替换的任务不重放', () => {
    expect(isResumableTaskPlan(plan)).toBe(true);
    expect(isResumableTaskPlan({ ...plan, status: 'failed' })).toBe(true);
    expect(isResumableTaskPlan({ ...plan, status: 'completed' })).toBe(false);
  });
});
