/**
 * 插件与网络访问过程日志渲染器。
 * 纯展示、不写会话历史；步骤文本始终通过 textContent 构造。
 */
import type { PluginTraceStep } from '../../../../../domain/plugin/types';

export class PluginTraceRenderer {
  private readonly bindCopyButtons: (container: Element) => void;

  constructor(bindCopyButtons: (container: Element) => void) {
    this.bindCopyButtons = bindCopyButtons;
  }

  /** 实时过程块状态；一次 Agent turn 一个实例，clearMessages 时清空 */
  private pluginTraceView: {
    wrapper: HTMLElement;
    summary: HTMLElement;
    summaryText: HTMLElement;
    upgradeButton: HTMLButtonElement | null;
    list: HTMLElement;
    count: number;
    failed: number;
    /** 标题前缀；插件调试与网络访问过程各自区分 */
    title: string;
  } | null = null;

  /** 当前弹层正在查看的步骤；同一工具步骤完成时原位刷新详情。 */
  private activeTraceDetailKey: string | null = null;
  /** 当前弹层可浏览的步骤（仅所属过程块内）与当前位置。 */
  private traceDetailSteps: PluginTraceStep[] = [];
  private traceDetailIndex = -1;
  private traceDetailList: HTMLElement | null = null;

  private traceDetailKey(step: PluginTraceStep): string {
    return `${step.source}:${step.attempt}:${step.phase}:${step.toolName ?? ''}`;
  }

  private renderTraceDetail(step: PluginTraceStep): void {
    const modal = document.getElementById('pluginTraceDetailModal');
    const title = modal?.querySelector<HTMLElement>('[data-trace-detail-title]');
    const status = modal?.querySelector<HTMLElement>('[data-trace-detail-status]');
    const args = modal?.querySelector<HTMLElement>('[data-trace-detail-arguments]');
    const result = modal?.querySelector<HTMLElement>('[data-trace-detail-result]');
    const detail = modal?.querySelector<HTMLElement>('[data-trace-detail-description]');
    const code = modal?.querySelector<HTMLElement>('[data-trace-detail-code]');
    const argsSection = modal?.querySelector<HTMLElement>('[data-trace-detail-arguments-section]');
    const resultSection = modal?.querySelector<HTMLElement>('[data-trace-detail-result-section]');
    const codeSection = modal?.querySelector<HTMLElement>('[data-trace-detail-code-section]');
    if (!modal || !title || !status || !args || !result || !detail || !code || !argsSection || !resultSection || !codeSection) return;
    const sourceLabel = step.source === 'plugin' ? '插件' : '网络';
    title.textContent = `${sourceLabel} · 第 ${step.attempt} 轮 · ${step.phase}`;
    const toolLabel = modal.querySelector<HTMLElement>('[data-trace-detail-tool]');
    if (toolLabel) toolLabel.textContent = step.toolName ?? '';
    const duration = step.durationMs === undefined ? '' : ` · ${(step.durationMs / 1000).toFixed(2)} 秒`;
    status.textContent = (step.status === 'running' ? '执行中' : (step.ok ? '执行完成' : '执行失败')) + duration;
    status.className = `plugin-trace-modal__status${step.status === 'running' ? ' is-running' : step.ok ? ' is-ok' : ' is-fail'}`;
    args.textContent = step.arguments ?? '';
    result.textContent = step.observation ?? '';
    detail.textContent = step.detail;
    code.textContent = step.code ?? '';
    argsSection.hidden = !step.arguments;
    resultSection.hidden = !step.observation;
    codeSection.hidden = !step.code;
    this.updateTraceDetailNavigation();
  }

  private isTraceDetailOpen(): boolean {
    return document.getElementById('pluginTraceDetailModal')?.classList.contains('is-open') ?? false;
  }

  private closeTraceDetail(): void {
    document.getElementById('pluginTraceDetailModal')?.classList.remove('is-open');
    this.activeTraceDetailKey = null;
    this.traceDetailSteps = [];
    this.traceDetailIndex = -1;
    this.traceDetailList = null;
  }

  /** 同步上一条/下一条按钮、位置计数；切换详情后内容区回到顶部。 */
  private updateTraceDetailNavigation(): void {
    const modal = document.getElementById('pluginTraceDetailModal');
    if (!modal) return;
    const prev = modal.querySelector<HTMLButtonElement>('[data-trace-detail-prev]');
    const next = modal.querySelector<HTMLButtonElement>('[data-trace-detail-next]');
    const position = modal.querySelector<HTMLElement>('[data-trace-detail-position]');
    const total = this.traceDetailSteps.length;
    if (prev) prev.disabled = this.traceDetailIndex <= 0;
    if (next) next.disabled = this.traceDetailIndex < 0 || this.traceDetailIndex >= total - 1;
    if (position) position.textContent = total > 0 ? `${this.traceDetailIndex + 1} / ${total}` : '';
  }

  private showTraceDetailAt(index: number): void {
    const step = this.traceDetailSteps[index];
    if (!step) return;
    this.traceDetailIndex = index;
    this.activeTraceDetailKey = this.traceDetailKey(step);
    this.renderTraceDetail(step);
    const body = document.querySelector<HTMLElement>('#pluginTraceDetailModal .plugin-trace-modal__body');
    if (body) body.scrollTop = 0;
  }

  private openTraceDetail(step: PluginTraceStep, list?: HTMLElement): void {
    let modal = document.getElementById('pluginTraceDetailModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'pluginTraceDetailModal';
      modal.className = 'plugin-trace-modal';
      modal.innerHTML = `
        <section class="plugin-trace-modal__panel" role="dialog" aria-modal="true" aria-labelledby="pluginTraceDetailHeading">
          <header class="plugin-trace-modal__header">
            <div><div id="pluginTraceDetailHeading">访问详情</div><div class="plugin-trace-modal__subtitle" data-trace-detail-title></div><div class="plugin-trace-modal__subtitle" data-trace-detail-tool></div></div>
            <div class="plugin-trace-modal__header-right"><span data-trace-detail-status></span><div class="plugin-trace-modal__nav"><button type="button" class="plugin-trace-modal__nav-btn" data-trace-detail-prev aria-label="上一条详情" title="上一条详情"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"></path></svg></button><span class="plugin-trace-modal__position" data-trace-detail-position></span><button type="button" class="plugin-trace-modal__nav-btn" data-trace-detail-next aria-label="下一条详情" title="下一条详情"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"></path></svg></button></div><button type="button" class="plugin-trace-modal__close" aria-label="关闭详情">×</button></div>
          </header>
          <div class="plugin-trace-modal__body">
            <section><h4>执行说明</h4><pre data-trace-detail-description></pre></section>
            <section data-trace-detail-arguments-section><h4>调用参数</h4><pre data-trace-detail-arguments></pre></section>
            <section data-trace-detail-result-section><h4>执行结果 / 返回内容</h4><pre data-trace-detail-result></pre></section>
            <section data-trace-detail-code-section><h4>代码</h4><pre data-trace-detail-code></pre></section>
          </div>
        </section>`;
      document.body.appendChild(modal);
      const close = (): void => this.closeTraceDetail();
      modal.addEventListener('click', (event) => { if (event.target === modal) close(); });
      modal.querySelector('.plugin-trace-modal__close')?.addEventListener('click', close);
      modal.querySelector('[data-trace-detail-prev]')?.addEventListener('click', () => {
        this.showTraceDetailAt(this.traceDetailIndex - 1);
      });
      modal.querySelector('[data-trace-detail-next]')?.addEventListener('click', () => {
        this.showTraceDetailAt(this.traceDetailIndex + 1);
      });
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && modal?.classList.contains('is-open')) close();
      });
    }
    const rows = list ? Array.from(list.querySelectorAll<HTMLElement>('.plugin-trace__step')) : [];
    const clickedIndex = rows.findIndex((row) => this.traceStepByRow.get(row) === step);
    this.traceDetailList = clickedIndex >= 0 ? list ?? null : null;
    this.traceDetailSteps = clickedIndex >= 0
      ? rows.map((row) => this.traceStepByRow.get(row)).filter((item): item is PluginTraceStep => Boolean(item))
      : [step];
    this.showTraceDetailAt(clickedIndex >= 0 ? clickedIndex : 0);
    modal.classList.add('is-open');
  }

  /** 步骤行 → 最新步骤数据；弹层翻页与执行中步骤完成后同步刷新共用。 */
  private traceStepByRow = new WeakMap<HTMLElement, PluginTraceStep>();

  /** 生成一行步骤 DOM（实时与全量两种模式共用） */
  private buildTraceStepRow(step: PluginTraceStep): HTMLElement {
    const row = document.createElement('div');
    row.className = `plugin-trace__step${step.ok ? '' : ' plugin-trace__step--fail'}${step.status === 'running' ? ' plugin-trace__step--running' : ''}`;
    row.tabIndex = 0;
    row.setAttribute('role', 'button');
    row.setAttribute('aria-label', `查看 ${step.toolName ?? step.phase} 详情`);
    const open = (): void => {
      const current = this.traceStepByRow.get(row) ?? step;
      this.openTraceDetail(current, row.closest<HTMLElement>('.plugin-trace__list') ?? undefined);
    };
    row.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('button, .plugin-trace__code')) return;
      open();
    });
    row.addEventListener('keydown', (event) => {
      if (event.target !== row) return;
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); }
    });
    this.traceStepByRow.set(row, step);

    const head = document.createElement('div');
    head.className = 'plugin-trace__head';
    const tag = document.createElement('span');
    tag.className = 'plugin-trace__tag';
    const sourceLabel = step.source === 'plugin' ? '插件'
      : '网络';
    tag.textContent = `[${sourceLabel} · 第 ${step.attempt} 轮 · ${step.phase}]`;
    const flag = document.createElement('span');
    flag.className = 'plugin-trace__flag';
    flag.textContent = step.status === 'running' ? '…' : (step.ok ? '✓' : '✗');
    head.appendChild(tag);
    head.appendChild(flag);
    row.appendChild(head);

    const detail = document.createElement('div');
    detail.className = 'plugin-trace__detail';
    detail.textContent = step.detail;
    row.appendChild(detail);

    if (step.code !== undefined && step.code.trim()) {
      const codeDetails = document.createElement('details');
      codeDetails.className = 'plugin-trace__code';
      const codeSummary = document.createElement('summary');
      codeSummary.textContent = '查看本轮代码';
      codeDetails.appendChild(codeSummary);

      const tools = document.createElement('div');
      tools.className = 'plugin-trace__tools';
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'copy-btn';
      copyBtn.textContent = '复制本轮代码';
      copyBtn.setAttribute('data-copy', step.code);
      tools.appendChild(copyBtn);
      codeDetails.appendChild(tools);

      const pre = document.createElement('pre');
      pre.className = 'plugin-trace__pre';
      pre.textContent = step.code; // 完整源码，textContent 防注入
      codeDetails.appendChild(pre);
      row.appendChild(codeDetails);
    }
    return row;
  }

  private setTraceSummary(
    view: { summary: HTMLElement; summaryText: HTMLElement; count: number; failed: number; title: string },
    running: boolean,
    canceled = false,
  ): void {
    const state = running ? ' · 进行中' : canceled ? ' · 已结束' : (view.failed ? '' : ' · 完成');
    const success = document.createElement('span');
    success.className = 'plugin-trace__flag';
    success.textContent = `✓${view.count - view.failed}`;
    const failed = document.createElement('span');
    failed.className = 'plugin-trace__step--fail';
    const failedFlag = document.createElement('span');
    failedFlag.className = 'plugin-trace__flag';
    failedFlag.textContent = `✗${view.failed}`;
    failed.appendChild(failedFlag);
    view.summaryText.replaceChildren(document.createTextNode(`${view.title} · `), success, document.createTextNode(' '), failed, document.createTextNode(state));
  }

  /** 再次点击已沉淀图标时，展示本次保存的知识正文。 */
  private showSavedKnowledge(content: string): void {
    const dialog = document.createElement('dialog');
    dialog.className = 'plugin-trace-knowledge-dialog';
    dialog.style.cssText = 'width:min(720px,calc(100vw - 32px));max-height:80vh;border:0;border-radius:12px;padding:20px;box-shadow:0 12px 48px rgba(0,0,0,.24);';
    const heading = document.createElement('h3');
    heading.textContent = '本次执行沉淀的知识';
    const body = document.createElement('pre');
    body.textContent = content;
    body.style.cssText = 'max-height:60vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;line-height:1.6;';
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '关闭';
    close.style.cssText = 'display:block;margin:16px 0 0 auto;padding:8px 18px;';
    close.addEventListener('click', () => dialog.close());
    dialog.append(heading, body, close);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.appendChild(dialog);
    dialog.showModal();
  }

  /**
   * 开启实时过程块：立即在对话流里插入一个可展开的占位块，
   * 之后每产生一步就 append 一行 —— 用户能看到过程逐条出现，而非全部干完才列出。
   *
   * 契约：纯展示、不写会话历史；全程 textContent/createElement，绝不把 LLM 文本交给 innerHTML。
   */
  beginPluginTrace(title?: string, onTaskUpgrade?: () => void, onSaveKnowledge?: () => Promise<string | void | { message: string; content: string }>): boolean {
    const chatContainer = document.getElementById('chatContainer');
    if (!chatContainer) return false;
    // 上一轮遗留的块先收尾，避免同页出现两个进行中状态
    if (this.pluginTraceView) this.finishPluginTrace(true);
    // 新一轮过程块开始，旧弹层的浏览列表不再对应当前块
    this.closeTraceDetail();

    const wrapper = document.createElement('div');
    wrapper.className = 'plugin-trace';
    const details = document.createElement('details');
    details.className = 'plugin-trace__details';
    // 实时进行中默认展开，让用户不用手动点就能看到逐条进度；收尾后仍可手动折叠
    details.open = true;
    const summary = document.createElement('summary');
    summary.className = 'plugin-trace__summary';
    const summaryText = document.createElement('span');
    summaryText.className = 'plugin-trace__summary-text';
    summary.appendChild(summaryText);
    let upgradeButton: HTMLButtonElement | null = null;
    if (onTaskUpgrade) {
      upgradeButton = document.createElement('button');
      upgradeButton.type = 'button';
      upgradeButton.className = 'plugin-trace__upgrade';
      upgradeButton.textContent = '↗';
      upgradeButton.title = '升级为任务';
      upgradeButton.setAttribute('aria-label', '升级为任务');
      upgradeButton.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (upgradeButton!.disabled) return;
        upgradeButton!.disabled = true;
        upgradeButton!.classList.add('is-active');
        upgradeButton!.title = '升级请求已发送，等待模型生成并保存计划';
        try { onTaskUpgrade(); } catch {
          upgradeButton!.disabled = false;
          upgradeButton!.classList.remove('is-active');
          upgradeButton!.title = '升级为任务';
        }
      });
      summary.appendChild(upgradeButton);
    }
    if (onSaveKnowledge) {
      const saveButton = document.createElement('button');
      saveButton.type = 'button';
      saveButton.className = 'plugin-trace__knowledge';
      saveButton.textContent = '🧠';
      saveButton.title = '沉淀到记忆';
      saveButton.setAttribute('aria-label', '沉淀到记忆');
      let savedContent = '';
      saveButton.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (saveButton.classList.contains('is-saved')) {
          this.showSavedKnowledge(savedContent || saveButton.title);
          return;
        }
        if (saveButton.disabled) return;
        saveButton.disabled = true;
        saveButton.textContent = '…';
        void onSaveKnowledge().then((result) => {
          const saved = result && typeof result === 'object' ? result : undefined;
          const message = saved?.message ?? (typeof result === 'string' ? result : '已保存到记忆');
          savedContent = saved?.content ?? message;
          saveButton.disabled = false;
          saveButton.textContent = '🧠';
          saveButton.classList.add('is-saved');
          saveButton.title = message;
          saveButton.setAttribute('aria-label', '查看已沉淀的知识');
        }).catch((error: unknown) => {
          saveButton.disabled = false;
          saveButton.textContent = '🧠';
          saveButton.title = error instanceof Error ? error.message : '沉淀失败，请重试';
        });
      });
      summary.appendChild(saveButton);
    }
    details.appendChild(summary);
    const list = document.createElement('div');
    list.className = 'plugin-trace__list';
    details.appendChild(list);
    wrapper.appendChild(details);

    // 插到 typing 指示器之前（若有），保证「过程 → 打字中 → 主回复」顺序自然
    const typing = document.getElementById('typingIndicator');
    if (typing && typing.parentElement === chatContainer) {
      chatContainer.insertBefore(wrapper, typing);
    } else {
      chatContainer.appendChild(wrapper);
    }

    this.pluginTraceView = {
      wrapper, summary, summaryText, upgradeButton, list, count: 0, failed: 0,
      title: title ?? '🔧 插件调试过程',
    };
    this.setTraceSummary(this.pluginTraceView, true);
    return true;
  }

  setPluginTraceTaskMode(): void {
    const button = this.pluginTraceView?.upgradeButton;
    if (!button) return;
    button.disabled = true;
    button.classList.add('is-active');
    button.title = '当前已是任务模式';
    button.setAttribute('aria-label', '当前已是任务模式');
  }

  private updateUpgradeButtonState(step: PluginTraceStep, button: HTMLButtonElement | null): void {
    if (step.phase !== 'observe' || !button) return;
    if (step.detail.includes('已经处于任务模式')) {
      button.disabled = true;
      button.classList.add('is-active');
      button.title = '当前已是任务模式';
      return;
    }
    if (step.toolName === 'task_plan_save' && step.ok) {
      button.disabled = true;
      button.classList.add('is-active');
      button.title = '任务计划已生成并保存';
    } else if ((step.toolName === 'task_plan_save' && !step.ok) || (!step.ok && step.detail.includes('任务升级失败'))) {
      button.disabled = false;
      button.classList.remove('is-active');
      button.title = `任务计划保存失败：${step.detail}`;
    }
  }

  /**
   * 过程块更新后的自动跟随：过程块内部滚到底部，外层仍保持等待/进度提示条可见。
   * 两层滚动互不替代：只滚步骤行会挤掉提示条，只滚提示条则看不到最新步骤。
   */
  private scrollAfterPluginTraceUpdate(view: { list: HTMLElement }, row: HTMLElement): void {
    // .plugin-trace__list 自身有 max-height + overflow-y:auto，先把最新步骤带进它的可视区
    view.list.scrollTop = view.list.scrollHeight;
    const chatContainer = document.getElementById('chatContainer');
    const anchor = ['outputProgressIndicator', 'typingIndicator']
      .map((id) => document.getElementById(id))
      .find((node): node is HTMLElement => Boolean(node && node.parentElement === chatContainer && node.style.display !== 'none'));
    (anchor ?? row).scrollIntoView({ behavior: 'smooth', block: 'end' });
  }

  /** 实时追加一步；没有开启过程块时静默忽略（纯展示，不抛错） */
  appendPluginTraceStep(step: PluginTraceStep): void {
    const view = this.pluginTraceView;
    if (!view || !view.wrapper.isConnected) return;
    this.updateUpgradeButtonState(step, view.upgradeButton);
    const row = this.buildTraceStepRow(step);
    view.list.appendChild(row);
    if (this.isTraceDetailOpen() && this.traceDetailList === view.list) {
      this.traceDetailSteps.push(step);
      this.updateTraceDetailNavigation();
    }
    // 复制按钮复用既有 clipboard / execCommand 兜底逻辑（只绑定新行）
    this.bindCopyButtons(row);
    view.count++;
    if (!step.ok) view.failed++;
    this.setTraceSummary(view, true);
    // 只在用户没有手动折叠时自动滚动，避免打断查看历史步骤
    const details = view.wrapper.querySelector('details');
    if (details?.open) this.scrollAfterPluginTraceUpdate(view, row);
  }

  /** 将最后一条执行中步骤替换为最终结果，不额外增加步骤计数。 */
  updateLastPluginTraceStep(step: PluginTraceStep): void {
    const view = this.pluginTraceView;
    const previous = view?.list.lastElementChild as HTMLElement | null | undefined;
    if (!view || !previous || !view.wrapper.isConnected) return;
    this.updateUpgradeButtonState(step, view.upgradeButton);
    if (previous.classList.contains('plugin-trace__step--fail')) view.failed--;
    const completed = { ...step, status: 'complete' as const };
    const row = this.buildTraceStepRow(completed);
    previous.replaceWith(row);
    this.bindCopyButtons(row);
    if (this.isTraceDetailOpen() && this.traceDetailList === view.list) {
      const index = view.list.querySelectorAll('.plugin-trace__step').length - 1;
      if (index >= 0 && index < this.traceDetailSteps.length) {
        this.traceDetailSteps[index] = completed;
        if (index === this.traceDetailIndex) this.renderTraceDetail(completed);
      }
    } else if (this.activeTraceDetailKey === this.traceDetailKey(step)) {
      this.renderTraceDetail(completed);
    }
    if (!step.ok) view.failed++;
    this.setTraceSummary(view, true);
    const details = view.wrapper.querySelector('details');
    if (details?.open) this.scrollAfterPluginTraceUpdate(view, row);
  }

  /** 收尾：标题定稿、默认折叠回去（保留可展开）、进行中标记清除 */
  finishPluginTrace(ok: boolean, canceled = false): void {
    const view = this.pluginTraceView;
    if (!view) return;
    const details = view.wrapper.querySelector('details');
    if (details) details.open = false;
    this.setTraceSummary(view, false, canceled);
    if (view.upgradeButton) {
      view.upgradeButton.disabled = true;
      if (view.upgradeButton.textContent === '…') {
        view.upgradeButton.textContent = '!';
        view.upgradeButton.title = '升级请求未完成';
      }
    }
    if (canceled) view.wrapper.classList.add('plugin-trace--cancelled');
    else if (!ok) view.wrapper.classList.add('plugin-trace--failed');
    this.pluginTraceView = null;
  }

  /**
   * 全量渲染（可选实现，兼容旧行为 / 无实时能力时兜底）：
   * 一次性把已有步骤列进一个默认折叠的块。
   */
  async renderPluginTrace(steps: PluginTraceStep[], title?: string): Promise<void> {
    if (!steps || steps.length === 0) return;
    if (!this.beginPluginTrace(title)) return;
    for (const step of steps) this.appendPluginTraceStep(step);
    const failed = steps.filter((s) => !s.ok).length;
    this.finishPluginTrace(failed === 0);
  }

  /** 清空消息时关闭详情浏览状态，过程块本身仍按原行为由宿主消息流清理。 */
  closeDetails(): void {
    this.closeTraceDetail();
  }
}
