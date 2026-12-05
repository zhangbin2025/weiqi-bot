import { describe, expect, it, vi } from 'vitest';
import { createTaskResourceToolKit } from '../TaskPlanTools';
import type { ChatHistoryManager } from '../../assistant/ChatHistoryManager';
import type { TaskPlan } from '../TaskPlan';

const plan: TaskPlan = {
  id: 'task-completed', version: 1, title: '已完成研究', objective: '验证完整任务资源读取',
  analysis: '研究背景与分析内容', steps: [
    { id: 's1', description: '执行研究', status: 'completed', result: '研究结论：保留完整内容' },
  ], verification: ['核对结论'], status: 'completed', createdAt: 1, updatedAt: 2,
};

describe('task_resource_read', () => {
  it('读取已完成任务的完整档案，并支持连续 slice 还原全文', async () => {
    const trace = Array.from({ length: 150 }, (_, i) => ({
      id: `e${i}`, planId: plan.id, timestamp: i + 1, toolName: 'inspect',
      success: i % 2 === 0, detail: `执行观察记录 ${i}：${'详细结果'.repeat(80)}`,
    }));
    const history = {
      getSessionTaskIds: vi.fn().mockResolvedValue([plan.id]),
      getTaskResource: vi.fn().mockResolvedValue({
        taskPlan: plan, taskExecutionTrace: trace,
        messages: [{ role: 'user', content: '原始任务需求与背景', attachments: [] }],
      }),
    } as unknown as ChatHistoryManager;
    const kit = await createTaskResourceToolKit(history, 'session-1');
    const read = kit.executors['task_resource_read']!;
    const info = await read(JSON.stringify({ taskId: plan.id, mode: 'info' }));
    expect(info.ok).toBe(true);
    expect(info.observation).toContain('字符');

    let offset = 0;
    let full = '';
    for (let i = 0; i < 50; i++) {
      const part = await read(JSON.stringify({ taskId: plan.id, mode: 'slice', offset }));
      expect(part.ok).toBe(true);
      const match = part.observation.match(/字符 (\d+)\/(\d+)\n([\s\S]*)\n\[本段范围 \[(\d+), (\d+)\)/);
      expect(match).not.toBeNull();
      full += match![3];
      offset = Number(match![5]);
      if (part.observation.includes('已到档案末尾')) break;
    }
    expect(full).toContain('研究背景与分析内容');
    expect(full).toContain('研究结论：保留完整内容');
    expect(full).toContain('执行观察记录 29');
    expect(full).toContain('原始任务需求与背景');
    expect(full).toContain('已完成研究');
  });

  it('短任务档案在 info 中直接完整返回，不再多走 slice', async () => {
    const history = {
      getSessionTaskIds: vi.fn().mockResolvedValue([plan.id]),
      getTaskResource: vi.fn().mockResolvedValue({
        taskPlan: plan, taskExecutionTrace: [],
        messages: [{ role: 'user', content: '原始需求全文', attachments: [] }],
      }),
    } as unknown as ChatHistoryManager;
    const kit = await createTaskResourceToolKit(history, 'session-1');
    const info = await kit.executors['task_resource_read']!(JSON.stringify({
      taskId: plan.id, mode: 'info',
    }));
    expect(info.observation).toContain('研究结论：保留完整内容');
    expect(info.observation).toContain('原始需求全文');
  });

  it('任务档案 info 同时带回原会话的图片和生成文件附件', async () => {
    const history = {
      getSessionTaskIds: vi.fn().mockResolvedValue([plan.id]),
      getTaskResource: vi.fn().mockResolvedValue({
        taskPlan: plan, taskExecutionTrace: [],
        messages: [{
          role: 'user', content: '请分析附件',
          attachments: [
            { kind: 'image', mimeType: 'image/png', dataUri: 'data:image/png;base64,AA==', label: '原图.png' },
            { kind: 'file', mimeType: 'text/plain', blob: new Blob(['output']), label: '结果.txt', outputTaskId: 'output-1' },
          ],
        }],
      }),
    } as unknown as ChatHistoryManager;
    const kit = await createTaskResourceToolKit(history, 'session-1');
    const info = await kit.executors['task_resource_read']!(JSON.stringify({
      taskId: plan.id, mode: 'info',
    }));
    expect(info.observation).toContain('output');
    expect(info.parts).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'image', label: '原图.png' }),
      expect.objectContaining({ type: 'text', text: expect.stringContaining('output-1') }),
    ]));
  });

  it('拒绝读取未附加到当前会话的任务', async () => {
    const history = {
      getSessionTaskIds: vi.fn().mockResolvedValueOnce([plan.id]).mockResolvedValue([]),
      getTaskResource: vi.fn(),
    } as unknown as ChatHistoryManager;
    const kit = await createTaskResourceToolKit(history, 'session-1');
    const result = await kit.executors['task_resource_read']!(JSON.stringify({
      taskId: plan.id, mode: 'info',
    }));
    expect(result.ok).toBe(false);
    expect(history.getTaskResource).not.toHaveBeenCalled();
  });
});
