import type { MiniAppLLMEvent } from '../../../../../application/mini-app/MiniAppTypes';

type ExecutionState = 'running' | 'completed' | 'failed' | 'stopped';

/** 宿主统一呈现小程序 LLM 执行状态；小程序无需自行实现进度 UI。 */
export class MiniAppExecutionProgress {
  readonly element: HTMLElement;
  private activeId = '';
  private state: ExecutionState = 'running';
  private characters = 0;
  private modelStarted = false;
  private stopRequested = false;
  private readonly entries: string[] = [];
  private output = '';
  private error = '';
  private hideTimer: number | undefined;

  constructor(private readonly onStop: (id: string) => void) {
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
    this.stopRequested = false;
    this.entries.length = 0;
    this.output = '';
    this.error = '';
    this.render();
  }

  handle(id: string, event: MiniAppLLMEvent): void {
    if (id !== this.activeId || this.state !== 'running' || this.stopRequested) return;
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

  finish(id: string, error?: string, stopped = false): void {
    if (id !== this.activeId) return;
    this.state = stopped ? 'stopped' : error ? 'failed' : 'completed';
    this.error = error || '';
    this.render();
    this.hideTimer = window.setTimeout(() => {
      if (this.activeId === id) {
        this.activeId = '';
        this.element.style.display = 'none';
        this.element.replaceChildren();
      }
    }, error ? 5000 : 1800);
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
      background: 'rgba(15, 18, 30, .34)',
      pointerEvents: 'auto',
    });

    const panel = document.createElement('div');
    Object.assign(panel.style, {
      position: 'relative',
      width: 'min(720px, 100%)',
      maxHeight: 'min(72vh, 620px)',
      margin: '0 12px max(12px, env(safe-area-inset-bottom))',
      padding: '18px 18px 16px',
      border: '1px solid rgba(120, 120, 145, .2)',
      borderRadius: '20px',
      background: '#fff',
      color: '#252538',
      boxShadow: '0 12px 40px rgba(10, 12, 28, .24)',
      overflow: 'hidden',
      pointerEvents: 'auto',
      boxSizing: 'border-box',
    });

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
      : this.state === 'stopping' ? 'AI 正在停止'
        : this.state === 'stopped' ? 'AI 已停止'
          : this.state === 'completed' ? 'AI 执行完成' : 'AI 执行失败';
    Object.assign(heading.style, { fontSize: '15px', fontWeight: '700' });
    header.append(heading);

    if (this.state === 'running') {
      const stop = document.createElement('button');
      stop.type = 'button';
      stop.textContent = this.stopRequested ? '正在停止…' : '停止';
      stop.disabled = this.stopRequested;
      Object.assign(stop.style, {
        border: '0',
        borderRadius: '8px',
        padding: '7px 11px',
        background: this.stopRequested ? '#f1f0f8' : '#fff0f0',
        color: this.stopRequested ? '#777' : '#c43d3d',
        font: '600 13px system-ui, sans-serif',
        cursor: this.stopRequested ? 'default' : 'pointer',
      });
      stop.addEventListener('click', () => {
        if (this.stopRequested || !this.activeId) return;
        this.stopRequested = true;
        this.render();
        this.onStop(this.activeId);
      });
      header.append(stop);
    }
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
    if (this.stopRequested) this.appendLine(body, '正在停止当前 AI 任务…', true);
    if (this.state === 'stopped') this.appendLine(body, '本次执行已取消', true);
    panel.append(body);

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
