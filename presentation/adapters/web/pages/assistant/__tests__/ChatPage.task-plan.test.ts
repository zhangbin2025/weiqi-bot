import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatSessionController } from '../chat-page/ChatSessionController';

describe('ChatPage task plan actions', () => {
  beforeEach(() => { document.body.innerHTML = '<div id="chatContainer"><div class="task-plan-actions">旧按钮</div></div>'; });

  it('不再显示确认或取消按钮，只清理旧版残留操作区', async () => {
    const sessions = Object.create(ChatSessionController.prototype) as ChatSessionController;
    await sessions.renderTaskPlanActions();
    expect(document.querySelector('.task-plan-actions')).toBeNull();
  });
});
