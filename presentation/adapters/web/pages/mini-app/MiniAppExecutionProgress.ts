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
  private hideTimer: number | undefined;

  constructor() {
    this.element = document.createElement('section');
    this.element.setAttribute('aria-live', 'polite');
    Object.assign(this.element.style, {
      position: 'absolute',
      zIndex: '5',
      left: '50%',
      bottom: 'max(16px, env(safe-area-inset-bottom))',
      transform: 'translateX(-50%)',
      width: 'min(680px, calc(100% - 32px))',
      maxHeight: '42%',
      overflowY: 'auto',
      padding: '0',
      pointerEvents: 'none',
      fontFamily: 'system-ui, sans-serif',
      display: 'none',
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
        if (this.entries.length > 4) this.entries.shift();
      }
    } else if (event.type === 'output') {
      this.output = (event.status === 'completed' ? '已生成 ' : '正在生成 ')
        + event.filename + '（' + event.characters.toLocaleString() + ' 字符）';
    }
    this.render();
  }

  finish(id: string, error?: string): void {
    if (id !== this.activeId) return;
    this.state = error ? 'failed' : 'completed';
    this.error = error || '';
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
    const card = document.createElement('div');
    Object.assign(card.style, {
      padding: '12px 14px',
      border: '1px solid rgba(120, 120, 145, .22)',
      borderRadius: '14px',
      background: 'rgba(255, 255, 255, .97)',
      color: '#303044',
      boxShadow: '0 8px 28px rgba(20, 20, 45, .16)',
      fontSize: '13px',
      lineHeight: '1.55',
      overflowWrap: 'anywhere',
    });

    const heading = document.createElement('div');
    heading.textContent = this.state === 'running'
      ? 'AI 正在执行'
      : this.state === 'completed' ? 'AI 执行完成' : 'AI 执行失败';
    heading.style.fontWeight = '650';
    card.append(heading);

    if (this.state === 'running' && this.modelStarted) {
      this.appendLine(card, '模型流式生成中 · 已接收 ' + this.characters.toLocaleString() + ' 字符', true);
    }
    for (const entry of this.entries) this.appendLine(card, entry, false);
    if (this.output) this.appendLine(card, this.output, true);
    if (this.error) this.appendLine(card, this.error, false);
    if (this.state === 'running' && !this.modelStarted && !this.entries.length && !this.output) {
      this.appendLine(card, '正在准备执行环境…', false);
    }

    this.element.replaceChildren(card);
    this.element.style.display = 'block';
  }

  private appendLine(parent: HTMLElement, value: string, emphasized: boolean): void {
    const line = document.createElement('div');
    line.textContent = value;
    line.style.marginTop = '4px';
    line.style.color = emphasized ? '#5146a8' : '#737487';
    if (emphasized) line.style.fontWeight = '600';
    parent.append(line);
  }

  private clearTimer(): void {
    if (this.hideTimer !== undefined) window.clearTimeout(this.hideTimer);
    this.hideTimer = undefined;
  }
}
