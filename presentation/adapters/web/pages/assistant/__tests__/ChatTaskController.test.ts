import { describe, expect, it, vi } from 'vitest';
import type { ChatHistoryManager } from '../../../../../application/assistant/ChatHistoryManager';
import type { WebDialog } from '../../../components/Dialog';
import { ChatTaskController } from '../chat-page/ChatTaskController';

describe('ChatTaskController 异步面板生命周期', () => {
  it('读取任务期间切换会话时丢弃旧结果，不打开过期面板', async () => {
    let resolvePlans!: (
      plans: Awaited<ReturnType<ChatHistoryManager['getAllTaskPlans']>>,
    ) => void;
    const plansPromise = new Promise<Awaited<ReturnType<ChatHistoryManager['getAllTaskPlans']>>>(
      (resolve) => { resolvePlans = resolve; },
    );
    let currentSessionId = 'session-old';
    const history = {
      getCurrentSession: () => ({ sessionId: currentSessionId }),
      getAllTaskPlans: vi.fn(() => plansPromise),
      getSessionTaskIds: vi.fn(async () => []),
    };
    const show = vi.fn(async () => false);
    const controller = new ChatTaskController({
      getHistory: () => history as unknown as ChatHistoryManager,
      dialog: { show } as unknown as WebDialog,
      escapeHtml: (value) => value,
      abortCurrentResponse: vi.fn(),
    });

    const pending = controller.showTaskPanel();
    currentSessionId = 'session-new';
    resolvePlans([]);
    await pending;

    expect(show).not.toHaveBeenCalled();
  });
});
