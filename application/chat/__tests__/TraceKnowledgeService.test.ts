import { describe, expect, it, vi } from 'vitest';
import type { IModelGateway } from '../../model/IModelGateway';
import type { LLMTraceRecord } from '../ToolLoopTraceStore';
import { compactExecutionTrace, distillTraceProjectKnowledge } from '../TraceKnowledgeService';

function trace(): LLMTraceRecord {
  return {
    id: 'trace-1',
    startedAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:01:00.000Z',
    metadata: { source: 'plugin', userRequest: '当前执行输入：检查围棋知识小程序默认批量数量' },
    helpModules: ['github'],
    events: [
      { type: 'model_request', messagesDelta: [
        { role: 'system', content: 'system prompt must not be used as evidence' },
        { role: 'user', content: '上一会话的历史内容不得进入沉淀' },
      ] },
      { type: 'tool_result', tool: 'github_fetch_file', ok: true, detail: '读取文件成功', observation: 'scripts/state.js: BATCH_SIZE: 5' },
      { type: 'final', reply: '默认每批获取 5 个知识点。' },
    ],
  };
}

describe('TraceKnowledgeService', () => {
  it('compacts only user requests, tool results and final reply from the supplied trace', () => {
    const value = JSON.parse(compactExecutionTrace(trace())) as {
      helpModules: string[];
      events: Array<Record<string, unknown>>;
    };
    expect(value.helpModules).toEqual(['github']);
    expect(JSON.stringify(value)).toContain('当前执行输入：检查围棋知识小程序默认批量数量');
    expect(JSON.stringify(value)).not.toContain('上一会话的历史内容不得进入沉淀');
    expect(JSON.stringify(value)).toContain('scripts/state.js: BATCH_SIZE: 5');
    expect(JSON.stringify(value)).toContain('默认每批获取 5 个知识点');
    expect(JSON.stringify(value)).not.toContain('system prompt must not be used as evidence');
  });

  it('asks the model to distill the supplied trace and returns structured project knowledge', async () => {
    const execute = vi.fn().mockResolvedValue({
      text: JSON.stringify({
        title: '围棋知识小程序批量数量',
        summary: '默认每批获取 5 个知识点。',
        content: '依据：scripts/state.js 中 BATCH_SIZE 为 5。',
      }),
      truncated: false,
    });
    const gateway = { isReady: () => true, execute } as unknown as IModelGateway;
    const result = await distillTraceProjectKnowledge(gateway, trace());
    expect(result?.title).toBe('围棋知识小程序批量数量');
    expect(execute).toHaveBeenCalledOnce();
    expect(execute.mock.calls[0]?.[0].messages[1]?.content).toContain('scripts/state.js');
  });

  it('returns no project entry when the trace has no reusable project knowledge', async () => {
    const gateway = {
      isReady: () => true,
      execute: async () => ({ text: '{"title":"无","summary":"","content":""}', truncated: false }),
    } as unknown as IModelGateway;
    await expect(distillTraceProjectKnowledge(gateway, trace())).resolves.toBeUndefined();
  });
});
