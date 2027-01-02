import type { PlmModelInfo } from '@weiqi/plm';
import type { MiniAppPlmService } from '../../../../../application/mini-app/MiniAppPlmService';

/** PLM模型状态与装载入口。 */
export class MiniAppPlmModelDialog {
  private dialog: HTMLDialogElement | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly service: MiniAppPlmService,
    private readonly onSelected: (model: PlmModelInfo) => void,
  ) {}

  async show(): Promise<void> {
    this.close();
    const dialog = document.createElement('dialog');
    this.dialog = dialog;
    dialog.style.cssText = 'width:min(520px,calc(100vw - 28px));max-height:80vh;padding:0;border:1px solid rgba(120,130,120,.35);border-radius:16px;background:var(--panel-bg,#fff);color:var(--text-color,#222);box-shadow:0 18px 60px rgba(0,0,0,.28);overflow:hidden;';
    dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener('close', () => { dialog.remove(); if (this.dialog === dialog) this.dialog = null; });
    const panel = document.createElement('section');
    panel.style.cssText = 'box-sizing:border-box;padding:18px;display:flex;flex-direction:column;gap:14px;';
    const header = document.createElement('header');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;';
    const title = document.createElement('strong');
    title.textContent = 'PLM结构化理解模型';
    title.style.fontSize = '16px';
    const close = this.makeButton('关闭');
    close.addEventListener('click', () => dialog.close());
    header.append(title, close);
    const description = document.createElement('p');
    description.textContent = 'PLM负责识别棋理概念并输出结构化理解，LLM负责将结果组织成自然语言说题。';
    description.style.cssText = 'margin:0;color:var(--muted-color,#777);font-size:13px;line-height:1.6;';
    const status = document.createElement('p');
    status.textContent = '正在检查PLM模型……';
    status.style.cssText = 'margin:0;font-size:13px;line-height:1.6;';
    const reload = this.makeButton('重新下载并装载PLM');
    reload.addEventListener('click', async () => {
      reload.disabled = true;
      reload.textContent = '正在下载、校验并装载……';
      status.textContent = '正在下载PLM模型文件并校验版本与维度。';
      try {
        const model = await this.service.selectModel();
        this.onSelected(model);
        status.textContent = this.describe(model, true);
        reload.textContent = '重新下载并装载PLM';
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : String(error);
        reload.textContent = '重试装载PLM';
      } finally {
        reload.disabled = false;
      }
    });
    panel.append(header, description, status, reload);
    dialog.append(panel);
    this.root.append(dialog);
    dialog.showModal();
    const current = await this.service.status();
    if (!this.dialog || this.dialog !== dialog) return;
    status.textContent = current.available && current.model
      ? this.describe(current.model, true)
      : 'PLM暂不可用：' + (current.error || '未知错误');
  }

  private describe(model: PlmModelInfo, loaded: boolean): string {
    return [
      loaded ? '当前已装载' : '模型可用',
      '版本 ' + model.version,
      '训练题目 ' + model.trainingProblemCount,
      '棋理标签 ' + model.conceptCount,
      '特征数 ' + model.featureCount,
    ].join(' · ');
  }

  private makeButton(label: string): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.style.cssText = 'border:1px solid var(--border-color,rgba(120,130,120,.4));border-radius:8px;padding:8px 12px;background:var(--button-bg,#f4f4f4);color:inherit;font-size:12px;cursor:pointer;';
    return button;
  }

  close(): void {
    this.dialog?.close();
    this.dialog?.remove();
    this.dialog = null;
  }
}
