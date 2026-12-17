/**
 * 当前会话的任务资源面板：绑定、恢复、清理和执行记录。
 */
import type { ChatHistoryManager } from '../../../../../../application/assistant/ChatHistoryManager';
import type { WebDialog } from '../../../components/Dialog';

export interface ChatTaskControllerDeps {
  getHistory: () => ChatHistoryManager;
  dialog: WebDialog;
  escapeHtml: (value: string) => string;
  abortCurrentResponse: () => void | undefined;
}

export class ChatTaskController {
  private taskPanelSeq = 0;

  constructor(private readonly deps: ChatTaskControllerDeps) {}

  /** 任务是用户资源：历史记录长期保留，绑定只影响当前会话，不删除任务正文。 */
  async showTaskPanel(): Promise<void> {
    const panelSeq = ++this.taskPanelSeq;
    const activeSessionId = this.deps.getHistory().getCurrentSession()?.sessionId;
    const sessionId = activeSessionId ?? '__chat_pending_attachments__';
    const hasActiveSession = activeSessionId !== undefined;

    let plans: Awaited<ReturnType<ChatHistoryManager['getAllTaskPlans']>>;
    let boundIds: string[];
    try {
      [plans, boundIds] = await Promise.all([
        this.deps.getHistory().getAllTaskPlans(),
        this.deps.getHistory().getSessionTaskIds(sessionId),
      ]);
    } catch (error) {
      if (panelSeq !== this.taskPanelSeq
        || (this.deps.getHistory().getCurrentSession()?.sessionId ?? undefined) !== sessionId) return;
      await this.deps.dialog.show({ type: 'alert', title: '任务读取失败', content: error instanceof Error ? error.message : '暂时无法读取任务。' });
      return;
    }
    // 面板读取期间可能切换了会话，或用户已打开更新的任务面板；旧结果不能覆盖新状态。
    if (panelSeq !== this.taskPanelSeq
      || this.deps.getHistory().getCurrentSession()?.sessionId !== activeSessionId) return;
    const byId = new Map(plans.map((plan) => [plan.id, plan]));
    const bound = boundIds.map((id) => byId.get(id)).filter((plan): plan is NonNullable<typeof plan> => Boolean(plan));
    const statusText: Record<string, string> = { pending: '未完成', running: '执行中', completed: '已完成', failed: '失败' };
    const renderEntry = (plan: typeof plans[number], kind: 'bound' | 'history'): string => {
      const checked = boundIds.includes(plan.id) ? ' checked' : '';
      const control = kind === 'history'
        ? `<input type="checkbox" class="task-select" data-task-status="${plan.status}" value="${this.deps.escapeHtml(plan.id)}"${checked} aria-label="绑定任务 ${this.deps.escapeHtml(plan.title)}">`
        : '';
      const activate = ['pending', 'failed', 'running'].includes(plan.status)
        ? `<button type="button" class="task-activate" data-task-id="${this.deps.escapeHtml(plan.id)}">设为当前</button>` : '';
      const actions = kind === 'bound'
        ? `${activate}<button type="button" class="task-unbind" data-task-id="${this.deps.escapeHtml(plan.id)}">解绑</button>`
        : '';
      const summary = plan.objective || plan.analysis || '暂无摘要';
      return `<article class="task-entry" data-task-id="${this.deps.escapeHtml(plan.id)}">${control}
        <div class="task-entry__body">
          <strong title="${this.deps.escapeHtml(plan.title)}">${this.deps.escapeHtml(plan.title)}</strong>
          <span class="task-entry__meta"><span class="task-status task-status--${plan.status}">${statusText[plan.status] ?? plan.status}</span><span>${new Date(plan.createdAt).toLocaleString('zh-CN')}</span></span>
          <p class="task-entry__summary">${this.deps.escapeHtml(summary)}</p>
          <details><summary>执行详情</summary>
            <div class="task-entry__detail">${this.deps.escapeHtml(plan.objective)}

${plan.steps.map((step, index) => `${index + 1}. [${step.status}] ${step.description}${step.result ? `\n   ${step.result}` : ''}`).join(String.fromCharCode(10))}

验证：${this.deps.escapeHtml(plan.verification.join('；') || '未设置')}</div>
            <div class="task-trace" data-task-trace="${this.deps.escapeHtml(plan.id)}">加载执行记录…</div>
          </details>
        </div><div class="task-entry__actions">${actions}<button type="button" class="task-delete" data-task-id="${this.deps.escapeHtml(plan.id)}">删除</button></div>
      </article>`;
    };
    const content = `<div class="task-panel">
      <div class="memory-tabs" role="tablist" aria-label="任务资源">
        <button type="button" class="memory-tab is-active" data-task-tab="bound" role="tab" aria-selected="true">已绑定（${bound.length}）</button>
        <button type="button" class="memory-tab" data-task-tab="history" role="tab" aria-selected="false">历史（${plans.length}）</button>
      </div>
      <section class="memory-tab-panel is-active" data-task-panel="bound" role="tabpanel">
        ${bound.length ? bound.map((plan) => renderEntry(plan, 'bound')).join('') : (hasActiveSession ? '<p class="memory-empty">当前会话还没有绑定任务</p>' : '<p class="memory-empty">勾选历史任务并保存绑定后，将在开始新对话时自动关联。</p>')}
      </section>
      <section class="memory-tab-panel" data-task-panel="history" role="tabpanel">
        <p class="memory-help">选择要关联到当前会话的任务。未完成任务最多关联一个，已完成任务可关联多个。</p>
        ${plans.length ? plans.map((plan) => renderEntry(plan, 'history')).join('') : '<p class="memory-empty">还没有创建过任务</p>'}
      </section>
      <div class="task-cleanup"><label for="task-cleanup-days">删除创建时间早于</label><input id="task-cleanup-days" type="number" min="0" step="1" value="90"><span>天的任务</span><button type="button" id="task-cleanup-button">删除</button></div>
    </div>`;
    void this.deps.dialog.show({ type: 'custom', title: '会话任务', content, buttons: [{ id: 'close', text: '关闭' }, { id: 'bind', text: '保存绑定' }] });
    const taskDialog = document.querySelector<HTMLElement>('.web-dialog');
    if (taskDialog) {
      taskDialog.style.width = '480px';
      taskDialog.style.maxWidth = 'calc(100vw - 32px)';
      taskDialog.style.minWidth = '0';
      taskDialog.style.boxSizing = 'border-box';
    }
    document.querySelectorAll<HTMLInputElement>('.task-select').forEach((input) => input.addEventListener('change', () => {
      if (!input.checked || input.dataset['taskStatus'] === 'completed') return;
      document.querySelectorAll<HTMLInputElement>('.task-select').forEach((other) => {
        if (other !== input && other.dataset['taskStatus'] !== 'completed') other.checked = false;
      });
    }));
    document.querySelectorAll<HTMLButtonElement>('.memory-tab[data-task-tab]').forEach((tab) => tab.addEventListener('click', () => {
      const selected = tab.dataset['taskTab'];
      document.querySelectorAll<HTMLButtonElement>('.memory-tab[data-task-tab]').forEach((item) => {
        const active = item === tab; item.classList.toggle('is-active', active); item.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll<HTMLElement>('[data-task-panel]').forEach((panel) => panel.classList.toggle('is-active', panel.dataset['taskPanel'] === selected));
    }));
    document.querySelectorAll<HTMLButtonElement>('.task-activate').forEach((button) => button.addEventListener('click', () => {
      const id = button.dataset['taskId']; if (!id) return;
      if (!hasActiveSession) return;
      void this.deps.getHistory().activateTask(id, sessionId).then(() => { this.deps.dialog.close(); return this.showTaskPanel(); });
    }));
    document.querySelectorAll<HTMLButtonElement>('.task-unbind').forEach((button) => button.addEventListener('click', () => {
      const id = button.dataset['taskId']; if (!id) return;
      this.deps.dialog.close(); void this.deps.getHistory().unbindTaskFromSession(sessionId, id).then(() => this.showTaskPanel());
    }));
    document.querySelectorAll<HTMLButtonElement>('.task-delete').forEach((button) => button.addEventListener('click', async () => {
      const id = button.dataset['taskId']; if (!id) return;
      const plan = byId.get(id);
      if (!plan || !await this.deps.dialog.show({
        type: 'confirm', title: '删除任务',
        content: `确定删除任务“${this.deps.escapeHtml(plan.title)}”？聊天记录不会删除。`,
        confirmText: '删除', cancelText: '取消',
      })) return;
      void (async () => {
        const current = await this.deps.getHistory().getCurrentTaskPlan();
        if (current?.id === id) this.deps.abortCurrentResponse();
        await this.deps.getHistory().deleteTask(id);
        this.deps.dialog.close(); await this.showTaskPanel();
      })();
    }));
    const bindButton = document.querySelector<HTMLButtonElement>('.web-dialog__btn[data-btn-id="bind"]');
    bindButton?.addEventListener('click', () => {
      if (!sessionId) return;
      const panel = document.querySelector<HTMLElement>('.task-panel');
      const ids = panel ? Array.from(panel.querySelectorAll<HTMLInputElement>('.task-select:checked')).map((input) => input.value) : [];
      void this.deps.getHistory().setSessionTaskBindings(sessionId, ids).then(() => {
        const button = document.getElementById('taskBtn');
        if (button) button.title = `管理当前会话任务（已绑定 ${ids.length} 项）`;
      });
    });
    document.getElementById('task-cleanup-button')?.addEventListener('click', async () => {
      const input = document.getElementById('task-cleanup-days') as HTMLInputElement | null;
      const rawDays = input?.value.trim() ?? '';
      const days = Number(rawDays);
      if (!rawDays || !Number.isInteger(days) || days < 0) return;
      const confirmed = await this.deps.dialog.show({
        type: 'confirm', title: '清理历史任务',
        content: `确定删除创建时间早于 ${days} 天的所有任务？此操作不可撤销。`,
        confirmText: '删除', cancelText: '取消',
      });
      if (!confirmed) return;
      void (async () => {
        const active = await this.deps.getHistory().getCurrentTaskPlan();
        if (active && active.createdAt < Date.now() - days * 24 * 60 * 60 * 1000) this.deps.abortCurrentResponse();
        return this.deps.getHistory().deleteTasksOlderThan(days);
      })().then((count) => {
        this.deps.dialog.close(); return this.deps.dialog.show({ type: 'alert', title: '任务清理完成', content: `已删除 ${count} 条任务记录。` });
      }).then(() => this.showTaskPanel());
    });
    // 执行记录按需展开加载，不阻塞任务列表首屏。
    document.querySelectorAll<HTMLDetailsElement>('.task-entry details').forEach((details) => details.addEventListener('toggle', () => {
      if (!details.open) return;
      const container = details.querySelector<HTMLElement>('.task-trace');
      const id = container?.dataset['taskTrace']; if (!container || !id || container.dataset['loaded']) return;
      container.dataset['loaded'] = 'true';
      void this.deps.getHistory().getTaskExecutionTrace(id).then((events) => {
        if (panelSeq !== this.taskPanelSeq || !container.isConnected) return;
        container.textContent = events.length ? events.map((event) => `${new Date(event.timestamp).toLocaleString('zh-CN')} · ${event.success ? '成功' : '失败'} · ${event.toolName}：${event.detail}`).join(String.fromCharCode(10)) : '暂无执行记录';
      });
    }));
  }

}
