/**
 * 会话记忆上下文、推荐、搜索、绑定面板与导入导出。
 */
import type { MemoryPlugin, SessionMemoryContext } from '../../../../../../application/memory/MemoryPlugin';
import type { ChatHistoryManager } from '../../../../../../application/assistant/ChatHistoryManager';
import type { ChatUseCase } from '../../../../../../application/chat/ChatUseCase';
import type { MemorySessionBindingStore } from '../../../../../../infrastructure/memory/MemorySessionBindingStore';
import type { WebDialog } from '../../../components/Dialog';
import type { WebFileExporter } from '../../../../../../infrastructure/utils/export/WebFileExporter';
import { createMemoryToolKit } from '../../../../../../application/memory/MemoryTools';
import type { ToolKit } from '../../../../../../application/chat/ToolLoop';

export interface ChatMemoryControllerDeps {
  getMemoryPlugin: () => MemoryPlugin | undefined;
  getMemoryBindings: () => MemorySessionBindingStore | undefined;
  getHistory: () => ChatHistoryManager;
  isSessionListView: () => boolean;
  getUseCase: () => ChatUseCase;
  dialog: WebDialog;
  exporter: WebFileExporter;
  formatTime: (timestamp: number) => string;
  escapeHtml: (value: string) => string;
}

export class ChatMemoryController {
  private memoryPanelSeq = 0;

  constructor(private readonly deps: ChatMemoryControllerDeps) {}

  /** 内置记忆插件卡片：负责导入/导出；条目浏览与会话绑定由 Chat 页记忆弹层管理。 */
  async loadBoundMemoryContext(sessionId: string): Promise<SessionMemoryContext> {
    const memory = this.deps.getMemoryPlugin();
    const bindings = this.deps.getMemoryBindings();
    if (!memory || !bindings) return { projectContext: '', toolModules: [] };
    const ids = await bindings.list(sessionId);
    const entries = await memory.readEntries(ids);
    return {
      projectContext: entries.filter((entry) => entry.kind !== 'tool-module').map((entry) => entry.content).join('\n\n'),
      toolModules: [...new Set(entries.filter((entry) => entry.kind === 'tool-module')
        .map((entry) => entry.moduleId).filter((id): id is string => Boolean(id)))],
    };
  }

  /** 将本轮 Trace 的确定事实与项目总结写入统一记忆库，并绑定回原会话。 */
  async saveTraceKnowledge(sessionId: string, modules: readonly string[], project?: { title: string; summary: string; content: string }): Promise<void> {
    const memory = this.deps.getMemoryPlugin();
    const bindings = this.deps.getMemoryBindings();
    if (!memory || !bindings) throw new Error('记忆服务尚未就绪');
    const ids: string[] = [];
    for (const moduleId of [...new Set(modules)]) {
      const entry = await memory.writeEntry({
        kind: 'tool-module',
        moduleId,
        sourceSessionId: sessionId,
        title: '工具知识：' + moduleId,
        summary: '本会话已成功加载模块 ' + moduleId,
        content: '模块 ID：' + moduleId,
      });
      ids.push(entry.id);
    }
    if (project?.content.trim()) {
      const entry = await memory.writeEntry({
        kind: 'project',
        sourceSessionId: sessionId,
        title: project.title || '项目知识',
        summary: project.summary || '当前会话项目知识',
        content: project.content,
      });
      ids.push(entry.id);
    }
    if (ids.length) await bindings.bind(sessionId, ids);
  }

  /** 为当前会话创建显式记忆读取工具；读取成功后只绑定命中的条目。 */
  createSessionMemoryToolKit(sessionId: string): ToolKit {
    const memory = this.deps.getMemoryPlugin();
    if (!memory) throw new Error('记忆服务尚未就绪');
    return createMemoryToolKit(memory, async (query) => {
      const bindings = this.deps.getMemoryBindings();
      if (!bindings) return;
      const entries = await memory.listEntries();
      const normalized = query.toLocaleLowerCase();
      const terms = normalized === '*' ? [] : normalized.split(/[\s，,、；;：:。.!！?？]+/).filter(Boolean);
      const matched = entries.filter((entry) => normalized === '*'
        || terms.some((term) => (entry.title + '\n' + entry.content).toLocaleLowerCase().includes(term)));
      await bindings.bind(sessionId, matched.map((entry) => entry.id));
    });
  }

  /** 「最近使用」按绑定关系的 updatedAt 从新到旧列出可恢复的记忆；只展示，不自动绑定。 */
  async recentMemoryEntries(sessionId: string): Promise<Array<{ id: string; title: string; summary: string; characterCount: number; sourceTitle: string; updatedAt: number }>> {
    const memory = this.deps.getMemoryPlugin();
    const memoryBindings = this.deps.getMemoryBindings();
    if (!memory || !memoryBindings) return [];
    const [bindings, sessions, entries] = await Promise.all([
      memoryBindings.listRecentBindings(), this.deps.getHistory().getAllSessions(), memory.listEntries(),
    ]);
    const sessionById = new Map(sessions.map((session) => [session.sessionId, session]));
    const entryById = new Map(entries.map((entry) => [entry.id, entry]));
    const seen = new Set<string>();
    const recent: Array<{ id: string; title: string; summary: string; characterCount: number; sourceTitle: string; updatedAt: number }> = [];
    for (const binding of bindings) {
      if (binding.sessionId === sessionId || !sessionById.has(binding.sessionId)) continue;
      const sourceTitle = sessionById.get(binding.sessionId)?.data.title || '未命名会话';
      for (const id of binding.memoryIds) {
        const entry = entryById.get(id);
        if (!entry || seen.has(id)) continue;
        seen.add(id);
        recent.push({ id: entry.id, title: entry.title, summary: entry.summary, characterCount: entry.characterCount, sourceTitle, updatedAt: binding.updatedAt });
      }
    }
    return recent;
  }

  /** 当前会话有绑定时默认看「已绑定」，绑定为空时默认看「最近使用」。 */
  defaultMemoryTab(boundCount: number): 'bound' | 'recent' {
    return boundCount > 0 ? 'bound' : 'recent';
  }

  /** 根据当前会话内容对记忆条目做轻量相关性排序；推荐不等于绑定。 */
  async recommendMemoryEntries(sessionId: string): Promise<Array<{ id: string; title: string; summary: string; characterCount: number }>> {
    const memory = this.deps.getMemoryPlugin();
    if (!memory) return [];
    const session = this.deps.getHistory().getCurrentSession();
    const messages = session?.sessionId === sessionId ? session.messages : [];
    const query = messages.slice(-8).map((message) => message.content).join(' ').slice(-4000).toLocaleLowerCase();
    const entries = await memory.listEntries();
    const segments = query.match(/[\p{Script=Han}]+|[a-z0-9_-]{3,}/giu) ?? [];
    const terms = segments.flatMap((segment) => {
      if (!/^[\p{Script=Han}]+$/u.test(segment)) return [segment];
      if (segment.length === 1) return [segment];
      return Array.from({ length: segment.length - 1 }, (_, index) => segment.slice(index, index + 2));
    });
    // 先用本地标题/摘要做候选召回，再让 LLM 从有限候选中排序；不发送记忆正文。
    const scored = entries.map((entry) => {
      const title = entry.title.toLocaleLowerCase();
      const summary = entry.summary.toLocaleLowerCase();
      const score = terms.reduce((total, term) => {
        const normalized = term.toLocaleLowerCase();
        return total + (title.includes(normalized) ? Math.min(term.length, 6) * 3
          : summary.includes(normalized) ? Math.min(term.length, 6) : 0);
      }, 0);
      return { entry, score };
    }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score).slice(0, 20);

    const recommendations = new Map(scored.map(({ entry }) => [entry.id, {
      id: entry.id, title: entry.title, summary: entry.summary, characterCount: entry.characterCount,
    }]));
    // 最近使用过的记忆也作为候选，适合用户开新会话继续此前话题；只推荐，不自动绑定。
    if (query) {
      const recent = await this.recentMemoryEntries(sessionId);
      for (const { id, title, summary, characterCount } of recent) {
        recommendations.set(id, { id, title, summary, characterCount });
      }
    }
    const candidates = [...recommendations.values()].slice(0, 30);
    const candidateIds = await this.deps.getUseCase().recommendMemoryIds(query, candidates.map(({ id, title, summary }) => ({ id, title, summary })));
    const selectedIds = candidateIds ?? candidates.slice(0, 12).map((entry) => entry.id);
    const byId = new Map(candidates.map((entry) => [entry.id, entry]));
    return selectedIds.map((id) => byId.get(id)).filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
      .map((entry) => ({ id: entry.id, title: entry.title, summary: entry.summary, characterCount: entry.characterCount }));
  }

  /** 每次搜索都从持久化存储读取，避免记忆写入后继续使用打开面板时的旧列表。 */
  async searchMemoryEntries(
    query: string,
    excludedIds: ReadonlySet<string>,
  ): Promise<{ entries: Awaited<ReturnType<MemoryPlugin['listEntries']>>; matches: Awaited<ReturnType<MemoryPlugin['listEntries']>> }> {
    const memory = this.deps.getMemoryPlugin();
    if (!memory) return { entries: [], matches: [] };
    const entries = await memory.listEntries();
    const matches = query === '*'
      ? entries.filter((entry) => !excludedIds.has(entry.id))
      : entries.filter((entry) => !excludedIds.has(entry.id)
        && (query.match(/[\\p{Script=Han}]{2,}|[a-z0-9_-]{3,}/giu) ?? [query])
          .some((term) => `${entry.title} ${entry.summary}`.toLocaleLowerCase().includes(term)));
    return { entries, matches };
  }

  async showMemoryPanel(): Promise<void> {
    const panelSeq = ++this.memoryPanelSeq;
    // 列表视图代表新会话；HistoryManager 暂时保留旧会话指针供已取消请求收尾，不能把它当作当前绑定。
    const activeSessionId = this.deps.isSessionListView() ? null : this.deps.getHistory().getCurrentSession()?.sessionId ?? null;
    const sessionId = activeSessionId ?? '__chat_pending_attachments__';
    const memory = this.deps.getMemoryPlugin();
    const memoryBindings = this.deps.getMemoryBindings();
    if (!memory || !memoryBindings) {
      await this.deps.dialog.show({ type: 'alert', title: '记忆不可用', content: '当前记忆服务尚未就绪。' });
      return;
    }

    let boundIds: string[];
    let entries: Awaited<ReturnType<MemoryPlugin['listEntries']>>;
    try {
      [boundIds, entries] = await Promise.all([
        memoryBindings.list(sessionId), memory.listEntries(),
      ]);
    } catch (error) {
      await this.deps.dialog.show({ type: 'alert', title: '记忆读取失败', content: error instanceof Error ? error.message : '暂时无法读取记忆。' });
      return;
    }

    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const bound = boundIds.map((id) => byId.get(id)).filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
    const memoryButton = document.getElementById('memoryBtn');
    if (memoryButton) memoryButton.title = `管理当前会话记忆（已绑定 ${bound.length} 条）`;
    const boundSet = new Set(boundIds);
    let candidates: Array<{ id: string; title: string; summary: string; characterCount: number }> = [];

    const renderEntry = (entry: { id: string; title: string; summary: string; characterCount: number }, kind: 'bound' | 'candidate', meta?: string): string => {
      const wrapper = 'div';
      const isBound = boundSet.has(entry.id);
      return `
      <${wrapper} class="memory-entry">
        ${kind === 'candidate' ? `<input type="checkbox" class="memory-select" value="${this.deps.escapeHtml(entry.id)}" ${isBound ? 'disabled' : ''}>` : ''}
        <span class="memory-entry__body"><strong>${this.deps.escapeHtml(entry.title)}</strong>
        <span class="memory-entry__summary">${this.deps.escapeHtml(entry.summary)}</span>
        <span class="memory-entry__count">${entry.characterCount.toLocaleString('zh-CN')} 字符${meta ? ` · ${this.deps.escapeHtml(meta)}` : ''}${isBound ? ' · 已绑定' : ''}</span></span>
        <button type="button" class="memory-open" data-memory-id="${this.deps.escapeHtml(entry.id)}">查看</button>
        ${kind === 'bound' ? `<button type="button" class="memory-unbind" data-memory-id="${this.deps.escapeHtml(entry.id)}">解绑</button>` : ''}
      </${wrapper}>`;
    };

    const openEntry = async (id: string): Promise<void> => {
      const entry = (await memory.readEntries([id]))[0];
      if (!entry) {
        await this.deps.dialog.show({ type: 'alert', title: '记忆不可用', content: '这条记忆可能已被删除。' });
        return;
      }
      await this.deps.dialog.show({
        type: 'custom',
        title: entry.title,
        content: `<article class="memory-detail"><p>${this.deps.escapeHtml(entry.summary)}</p><pre>${this.deps.escapeHtml(entry.content)}</pre></article>`,
        buttons: [{ id: 'close', text: '关闭' }],
      });
    };
    const bindOpenButtons = (root: ParentNode): void => {
      root.querySelectorAll<HTMLButtonElement>('.memory-open').forEach((button) => {
        button.addEventListener('click', () => {
          const id = button.dataset['memoryId'];
          if (id) void openEntry(id);
        });
      });
    };

    const defaultTab = this.defaultMemoryTab(bound.length);
    const tabState = (tab: string): string => tab === defaultTab ? ' is-active' : '';
    const tabSelected = (tab: string): string => String(tab === defaultTab);
    const content = `<div class="memory-panel">
      <div class="memory-tabs" role="tablist" aria-label="记忆分类">
        <button type="button" class="memory-tab${tabState('bound')}" data-memory-tab="bound" role="tab" aria-selected="${tabSelected('bound')}">已绑定（${bound.length}）</button>
        <button type="button" class="memory-tab${tabState('recent')}" data-memory-tab="recent" role="tab" aria-selected="${tabSelected('recent')}">最近使用</button>
        <button type="button" class="memory-tab" data-memory-tab="recommended" role="tab" aria-selected="false">推荐记忆</button>
        <button type="button" class="memory-tab" data-memory-tab="library" role="tab" aria-selected="false">记忆库</button>
      </div>
      <section class="memory-tab-panel${tabState('bound')}" data-memory-panel="bound" role="tabpanel">
        ${bound.length ? bound.map((entry) => renderEntry(entry, 'bound')).join('') : '<p class="memory-empty">当前会话还没有绑定记忆</p>'}
      </section>
      <section class="memory-tab-panel${tabState('recent')}" data-memory-panel="recent" role="tabpanel">
        <p class="memory-help">按最近使用时间从新到旧展示其他会话用过的记忆；勾选后确认绑定，不会自动加载。</p>
        <div id="memory-recent"><p class="memory-empty">正在读取最近使用的记忆…</p></div>
      </section>
      <section class="memory-tab-panel" data-memory-panel="recommended" role="tabpanel">
        <p class="memory-help">根据当前会话内容推荐；推荐不会自动加载。</p>
        <div id="memory-recommendations"><p class="memory-empty">正在分析当前会话，查找相关记忆…</p></div>
      </section>
      <section class="memory-tab-panel" data-memory-panel="library" role="tabpanel">
        <input id="memory-search" type="search" placeholder="输入关键词搜索，输入 * 查看全部记忆"><div id="memory-search-results"></div>
      </section>
      <div class="memory-total">已选择 <span id="memory-selected-count">0</span> 条 · <span id="memory-selected-chars">0</span> 字符</div>
    </div>`;
    void this.deps.dialog.show({ type: 'custom', title: '会话记忆', content: activeSessionId ? content : content.replace('当前会话还没有绑定记忆','新会话尚未创建；确认绑定后将在开始新对话时自动关联'), buttons: [{ id: 'close', text: '关闭' }, { id: 'bind', text: '确认绑定' }] });
    const memoryPanel = document.querySelector<HTMLElement>('.memory-panel');
    if (memoryPanel) bindOpenButtons(memoryPanel);
    document.querySelectorAll<HTMLButtonElement>('.memory-tab').forEach((tab) => tab.addEventListener('click', () => {
      const selectedTab = tab.dataset['memoryTab'];
      document.querySelectorAll<HTMLButtonElement>('.memory-tab').forEach((item) => {
        const active = item === tab;
        item.classList.toggle('is-active', active);
        item.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll<HTMLElement>('.memory-tab-panel').forEach((panel) => {
        panel.classList.toggle('is-active', panel.dataset['memoryPanel'] === selectedTab);
      });
    }));

    const updateTotal = (): void => {
      const panel = document.querySelector<HTMLElement>('.memory-panel');
      if (!panel) return;
      const selected = Array.from(panel.querySelectorAll<HTMLInputElement>('.memory-select:checked'));
      const selectedEntries = [...new Set(selected.map((input) => input.value))]
        .map((id) => byId.get(id)).filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
      const count = panel.querySelector<HTMLElement>('#memory-selected-count');
      const chars = panel.querySelector<HTMLElement>('#memory-selected-chars');
      if (count) count.textContent = String(selectedEntries.length);
      if (chars) chars.textContent = selectedEntries.reduce((sum, entry) => sum + entry.characterCount, 0).toLocaleString('zh-CN');
      const bind = document.querySelector<HTMLButtonElement>('.web-dialog__btn[data-btn-id="bind"]');
      if (bind) bind.disabled = selectedEntries.length === 0;
    };

    document.querySelectorAll<HTMLButtonElement>('.memory-unbind').forEach((button) => button.addEventListener('click', () => {
      const id = button.dataset['memoryId'];
      if (!id) return;
      this.deps.dialog.close();
      void memoryBindings.unbind(sessionId, id).then(() => this.showMemoryPanel());
    }));

    const search = document.getElementById('memory-search') as HTMLInputElement | null;
    let searchSeq = 0;
    search?.addEventListener('input', () => {
      const query = search.value.trim().toLocaleLowerCase();
      const results = document.getElementById('memory-search-results');
      if (!results) return;
      const currentSeq = ++searchSeq;
      results.textContent = '';
      if (!query) return;
      // 各入口允许重复展示；已绑定状态在条目上标识。
      void this.searchMemoryEntries(query, new Set()).then(({ entries: latestEntries, matches }) => {
        if (currentSeq !== searchSeq || !results.isConnected) return;
        byId.clear();
        latestEntries.forEach((entry) => byId.set(entry.id, entry));
        for (const entry of matches) {
          const label = document.createElement('div');
          label.className = 'memory-entry memory-entry--search';
          const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.className = 'memory-select'; checkbox.value = entry.id;
          const isBound = boundSet.has(entry.id); checkbox.disabled = isBound;
          checkbox.addEventListener('change', updateTotal);
          const body = document.createElement('span'); body.className = 'memory-entry__body';
          const title = document.createElement('strong'); title.textContent = entry.title;
          const summary = document.createElement('span'); summary.className = 'memory-entry__summary'; summary.textContent = entry.summary;
          const count = document.createElement('span'); count.className = 'memory-entry__count'; count.textContent = `${entry.characterCount.toLocaleString('zh-CN')} 字符${isBound ? ' · 已绑定' : ''}`;
          body.append(title, summary, count);
          const open = document.createElement('button');
          open.type = 'button'; open.className = 'memory-open'; open.textContent = '查看';
          open.addEventListener('click', () => { void openEntry(entry.id); });
          const remove = document.createElement('button');
          remove.type = 'button'; remove.className = 'memory-delete'; remove.textContent = '删除';
          remove.title = '从记忆库永久删除，并清理所有会话绑定';
          remove.addEventListener('click', () => {
            void (async () => {
              const confirmed = await this.deps.dialog.show({
                type: 'confirm',
                title: '删除记忆',
                content: `确定永久删除“${entry.title}”吗？删除后所有会话都无法再使用这条记忆。`,
                confirmText: '删除', cancelText: '取消',
              });
              if (!confirmed) return;
              remove.disabled = true;
              try {
                await memory.deleteEntry(entry.id);
                await memoryBindings.removeMemoryId(entry.id);
                byId.delete(entry.id);
                label.remove();
                updateTotal();
              } catch (error) {
                remove.disabled = false;
                await this.deps.dialog.show({
                  type: 'alert', title: '删除失败',
                  content: error instanceof Error ? error.message : '无法删除这条记忆。',
                });
              }
            })();
          });
          label.append(checkbox, body, open, remove); results.append(label);
        }
        updateTotal();
      }).catch((error: unknown) => {
        if (currentSeq !== searchSeq || !results.isConnected) return;
        results.textContent = error instanceof Error ? `读取记忆失败：${error.message}` : '读取记忆失败';
      });
    });

    const bindButton = document.querySelector<HTMLButtonElement>('.web-dialog__btn[data-btn-id="bind"]');
    bindButton?.addEventListener('click', () => {
      const panel = document.querySelector<HTMLElement>('.memory-panel');
      const ids = panel ? Array.from(panel.querySelectorAll<HTMLInputElement>('.memory-select:checked')).map((input) => input.value) : [];
      void memoryBindings.bind(sessionId, ids).then(async () => {
        const count = (await memoryBindings.list(sessionId)).length;
        const button = document.getElementById('memoryBtn');
        if (button) button.title = `管理当前会话记忆（已绑定 ${count} 条）`;
      });
    });
    updateTotal();

    // 弹层先打开，再异步读取最近使用与模型推荐，避免等待阻塞用户查看/解绑已绑定记忆。
    const [recent, recommendations] = await Promise.all([
      this.recentMemoryEntries(sessionId).catch(() => []),
      this.recommendMemoryEntries(sessionId).catch(() => []),
    ]);
    const recentContainer = document.getElementById('memory-recent');
    const recommendationContainer = document.getElementById('memory-recommendations');
    if (panelSeq !== this.memoryPanelSeq || !recentContainer || !recommendationContainer) return; // 用户已关闭弹层或打开了更新的记忆弹层
    recentContainer.innerHTML = recent.length
      ? recent.map((entry) => renderEntry(entry, 'candidate', `${entry.sourceTitle} · ${this.deps.formatTime(entry.updatedAt)}`)).join('')
      : '<p class="memory-empty">暂无其他会话最近使用过的记忆</p>';
    bindOpenButtons(recentContainer);
    recentContainer.querySelectorAll<HTMLInputElement>('.memory-select').forEach((input) => input.addEventListener('change', updateTotal));
    // 推荐列表优先展示未绑定条目；已绑定条目仍保留在列表中。
    candidates = [...recommendations].sort((a, b) => Number(boundSet.has(a.id)) - Number(boundSet.has(b.id)));
    recommendationContainer.innerHTML = candidates.length
      ? candidates.map((entry) => renderEntry(entry, 'candidate')).join('')
      : '<p class="memory-empty">暂未找到明显相关的记忆</p>';
    bindOpenButtons(recommendationContainer);
    recommendationContainer.querySelectorAll<HTMLInputElement>('.memory-select').forEach((input) => input.addEventListener('change', updateTotal));
    updateTotal();
  }

  buildMemoryBuiltinCard(): HTMLElement {
    const card = document.createElement('section');
    card.className = 'plugin-card';
    card.style.cssText = 'padding:14px;margin-top:12px;border:1px solid #e5e3ef;border-radius:10px;background:#fff;';
    const heading = document.createElement('div');
    heading.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;';
    const title = document.createElement('strong');
    title.textContent = '🧠 记忆';
    const state = document.createElement('span');
    state.style.cssText = 'font-size:12px;color:#777;';
    state.textContent = this.deps.getMemoryPlugin() ? '已启用 · 本地存储' : '不可用';
    heading.append(title, state);
    card.appendChild(heading);

    const description = document.createElement('p');
    description.textContent = '普通记忆按用户指令读写；当前会话绑定的记忆会自动加载，其他会话的记忆需手动附加。记忆保存在当前浏览器，可导出备份或从 JSON 文件导入。';
    description.style.cssText = 'margin:8px 0 12px;color:#777;font-size:12px;line-height:1.6;';
    card.appendChild(description);

    const feedback = document.createElement('p');
    feedback.style.cssText = 'min-height:18px;margin:8px 0 0;font-size:12px;line-height:1.5;color:#555;overflow-wrap:anywhere;';
    card.appendChild(feedback);

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:12px;';
    card.appendChild(actions);
    const makeButton = (label: string): HTMLButtonElement => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.disabled = !this.deps.getMemoryPlugin();
      button.style.cssText = 'padding:8px 12px;border:1px solid #ddd;border-radius:7px;background:#fff;color:#555;font-size:12px;cursor:pointer;';
      actions.appendChild(button);
      return button;
    };
    const exportButton = makeButton('导出记忆');
    const importButton = makeButton('导入记忆');
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.json,application/json';
    fileInput.hidden = true;
    card.appendChild(fileInput);

    exportButton.addEventListener('click', () => {
      const memory = this.deps.getMemoryPlugin();
      if (!memory) return;
      exportButton.disabled = true;
      feedback.textContent = '正在导出记忆…';
      void memory.exportData().then(async (data) => {
        const result = await this.deps.exporter.exportJSON(data, 'weiqi-memory.json');
        if (!result.success) throw new Error(result.error ?? '导出失败');
        feedback.textContent = '记忆已导出。请妥善保管备份文件。';
      }).catch((error: unknown) => {
        feedback.textContent = error instanceof Error ? error.message : String(error);
      }).finally(() => { exportButton.disabled = false; });
    });

    importButton.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      const memory = this.deps.getMemoryPlugin();
      if (!file || !memory) return;
      importButton.disabled = true;
      void file.text().then(async (raw) => {
        let data: unknown;
        try { data = JSON.parse(raw) as unknown; }
        catch { throw new Error('文件不是有效的 JSON'); }
        const confirmed = await this.deps.dialog.show({
          type: 'confirm', title: '导入记忆',
          content: '导入记忆将替换当前浏览器中的全部记忆，建议先导出备份。确定继续吗？',
          confirmText: '替换并导入', cancelText: '取消',
        });
        if (!confirmed) {
          feedback.textContent = '已取消导入。';
          return;
        }
        await memory.importData(data);
        feedback.textContent = '记忆导入成功。';
      }).catch((error: unknown) => {
        feedback.textContent = error instanceof Error ? error.message : String(error);
      }).finally(() => {
        fileInput.value = '';
        importButton.disabled = false;
      });
    });
    return card;
  }


}
