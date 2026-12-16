import type { MiniAppLLMEvent } from '../../../../../application/mini-app/MiniAppTypes';

type ExecutionState = 'running' | 'completed' | 'failed';

/** 宿主统一呈现小程序 LLM 执行状态；小程序无需自行实现进度 UI。 */
export class MiniAppExecutionProgress {
  readonly element: HTMLElement;
  private activeId = '';
  private state: ExecutionState = 'running';
  private characters = 0;
  private modelStarted = false;
  private readonly entries: string[] = [];
  private output = '';
  private error = '';
  private collapsed = false;
  private hideTimer: number | undefined;

  constructor() {
    this.element = document.createElement('section');
    this.element.setAttribute('aria-live', 'polite');
    Object.assign(this.element.style, {
      position: 'fixed',
      zIndex: '2147483000',
      inset: '0',
      display: 'none',
      alignItems: 'flex-end',
      justifyContent: 'center',
      fontFamily: 'system-ui, sans-serif',
      pointerEvents: 'none',
    });
  }

  begin(id: string): void {
    this.clearTimer();
    this.activeId = id;
    this.state = 'running';
    this.characters = 0;
    this.modelStarted = false;
    this.entries.length = 0;
    this.output = '';
    this.error = '';
    this.collapsed = false;
    this.render();
  }

  handle(id: string, event: MiniAppLLMEvent): void {
    if (id !== this.activeId || this.state !== 'running') return;
    if (event.type === 'text') {
      if (event.reset) this.characters = 0;
      else if (event.text) this.characters += Array.from(event.text).length;
      if (event.text || event.reset) this.modelStarted = true;
    } else if (event.type === 'progress' && event.message) {
      const detail = event.toolName
        ? '工具 ' + event.toolName + ' · ' + event.message
        : event.message;
      if (this.entries[this.entries.length - 1] !== detail) {
        this.entries.push(detail);
        if (this.entries.length > 6) this.entries.shift();
      }
    } else if (event.type === 'output') {
      this.output = (event.status === 'completed' ? '已生成 ' : '正在生成 ')
        + event.filename + '（' + event.characters.toLocaleString() + ' 字符）';
    }
    this.render();
  }

  /** 在结果弹层打开前立即关闭执行弹层，避免两个宿主弹层重叠。 */
  dismiss(): void {
    this.clearTimer();
    this.activeId = '';
    this.element.style.display = 'none';
    this.element.replaceChildren();
  }

  finish(id: string, error?: string): void {
    if (id !== this.activeId) return;
    this.state = error ? 'failed' : 'completed';
    this.error = error || '';
    this.collapsed = false;
    this.render();
    this.hideTimer = window.setTimeout(() => {
      if (this.activeId === id) {
        this.activeId = '';
        this.element.style.display = 'none';
        this.element.replaceChildren();
      }
    }, error ? 5000 : 2200);
  }

  dispose(): void {
    this.clearTimer();
    this.activeId = '';
    this.element.remove();
  }

  private render(): void {
    const backdrop = document.createElement('div');
    Object.assign(backdrop.style, {
      position: 'absolute',
      inset: '0',
      background: this.collapsed ? 'transparent' : 'rgba(15, 18, 30, .34)',
      pointerEvents: this.collapsed ? 'none' : 'auto',
      transition: 'background .2s ease',
    });

    const panel = document.createElement('div');
    Object.assign(panel.style, {
      position: 'relative',
      width: 'min(720px, 100%)',
      maxHeight: this.collapsed ? 'none' : 'min(72vh, 620px)',
      margin: '0 12px max(12px, env(safe-area-inset-bottom))',
      padding: this.collapsed ? '0' : '18px 18px 16px',
      border: '1px solid rgba(120, 120, 145, .2)',
      borderRadius: this.collapsed ? '999px' : '20px',
      background: '#fff',
      color: '#252538',
      boxShadow: '0 12px 40px rgba(10, 12, 28, .24)',
      overflow: 'hidden',
      pointerEvents: 'auto',
      boxSizing: 'border-box',
      transform: this.collapsed ? 'translateY(0)' : 'translateY(0)',
      transition: 'all .22s ease',
    });

    if (this.collapsed) {
      const reopen = document.createElement('button');
      reopen.type = 'button';
      reopen.textContent = this.state === 'running'
        ? 'AI 正在执行 · ' + this.characters.toLocaleString() + ' 字符  展开'
        : this.state === 'completed' ? 'AI 执行完成  展开' : 'AI 执行失败  展开';
      Object.assign(reopen.style, {
        display: 'block',
        width: '100%',
        padding: '12px 18px',
        border: '0',
        borderRadius: '999px',
        background: 'transparent',
        color: '#5146a8',
        font: '600 13px system-ui, sans-serif',
        cursor: 'pointer',
      });
      reopen.addEventListener('click', () => {
        this.collapsed = false;
        this.render();
      });
      panel.append(reopen);
    } else {
      const header = document.createElement('div');
      Object.assign(header.style, {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '12px',
        marginBottom: '12px',
      });
      const heading = document.createElement('div');
      heading.textContent = this.state === 'running'
        ? 'AI 正在执行'
        : this.state === 'completed' ? 'AI 执行完成' : 'AI 执行失败';
      Object.assign(heading.style, { fontSize: '15px', fontWeight: '700' });
      const collapse = document.createElement('button');
      collapse.type = 'button';
      collapse.textContent = '收起';
      Object.assign(collapse.style, {
        border: '0',
        borderRadius: '8px',
        padding: '7px 11px',
        background: '#f1f0f8',
        color: '#5146a8',
        font: '600 13px system-ui, sans-serif',
        cursor: 'pointer',
      });
      collapse.addEventListener('click', () => {
        this.collapsed = true;
        this.render();
      });
      header.append(heading, collapse);
      panel.append(header);

      const body = document.createElement('div');
      Object.assign(body.style, {
        maxHeight: 'calc(min(72vh, 620px) - 78px)',
        overflowY: 'auto',
        overscrollBehavior: 'contain',
        fontSize: '13px',
        lineHeight: '1.6',
        overflowWrap: 'anywhere',
      });
      if (this.state === 'running' && this.modelStarted) {
        this.appendLine(body, '模型流式生成中 · 已接收 ' + this.characters.toLocaleString() + ' 字符', true);
      }
      for (const entry of this.entries) this.appendLine(body, entry, false);
      if (this.output) this.appendLine(body, this.output, true);
      if (this.error) this.appendLine(body, this.error, false);
      if (this.state === 'running' && !this.modelStarted && !this.entries.length && !this.output) {
        this.appendLine(body, '正在准备执行环境…', false);
      }
      panel.append(body);
    }

    this.element.replaceChildren(backdrop, panel);
    this.element.style.display = 'flex';
  }

  private appendLine(parent: HTMLElement, value: string, emphasized: boolean): void {
    const line = document.createElement('div');
    line.textContent = value;
    line.style.marginTop = '5px';
    line.style.color = emphasized ? '#5146a8' : '#737487';
    if (emphasized) line.style.fontWeight = '600';
    parent.append(line);
  }

  private clearTimer(): void {
    if (this.hideTimer !== undefined) window.clearTimeout(this.hideTimer);
    this.hideTimer = undefined;
  }
}
