import type { ExplainerModelInfo } from '@weiqi/explainer';
import type { MiniAppExplainerModelOption, MiniAppExplainerService } from '../../../../../application/mini-app/MiniAppExplainerService';

/** User-controlled model picker for the AI explanation mini-app. */
export class MiniAppExplainerModelDialog {
  private dialog: HTMLDialogElement | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly service: MiniAppExplainerService,
    private readonly onSelected: (model: ExplainerModelInfo) => void,
  ) {}

  async show(): Promise<void> {
    this.close();
    const dialog = document.createElement('dialog');
    this.dialog = dialog;
    dialog.style.cssText = [
      'width:min(560px,calc(100vw - 28px))',
      'max-height:min(80vh,720px)',
      'padding:0',
      'border:1px solid rgba(120,130,120,.35)',
      'border-radius:16px',
      'background:var(--panel-bg,#fff)',
      'color:var(--text-color,#222)',
      'box-shadow:0 18px 60px rgba(0,0,0,.28)',
      'overflow:hidden',
    ].join(';');
    dialog.addEventListener('click', event => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (this.dialog === dialog) this.dialog = null;
    });

    const panel = document.createElement('section');
    panel.style.cssText = 'box-sizing:border-box;padding:18px;display:flex;flex-direction:column;gap:14px;max-height:min(80vh,720px);overflow-y:auto;overscroll-behavior:contain;';
    const header = document.createElement('header');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;';
    const title = document.createElement('strong');
    title.textContent = '结构化理解模型';
    title.style.cssText = 'font-size:16px;';
    const close = this.makeButton('关闭', false);
    close.addEventListener('click', () => dialog.close());
    header.append(title, close);
    const description = document.createElement('p');
    description.textContent = '选择要下载并装载的模型。V4 当前为实验性棋理概念分类器，不等同于完整说题模型；切换只影响本机小程序。';
    description.style.cssText = 'margin:0;color:var(--muted-color,#777);font-size:13px;line-height:1.6;';
    const status = document.createElement('p');
    status.textContent = '正在读取当前模型和版本目录……';
    status.style.cssText = 'margin:0;font-size:13px;';
    const list = document.createElement('div');
    list.style.cssText = 'display:flex;flex-direction:column;gap:10px;';
    panel.append(header, description, status, list);
    dialog.append(panel);
    this.root.append(dialog);
    dialog.showModal();

    const [current, options] = await Promise.all([this.service.status(), this.service.listModels()]);
    if (!this.dialog || this.dialog !== dialog) return;
    let currentVersion = current.model?.version ?? '';
    let currentFamily = current.family ?? 'v3';
    status.textContent = current.available
      ? `当前装载：v${currentVersion}`
      : `当前模型不可用：${current.error ?? '未知错误'}`;
    list.replaceChildren();
    for (const option of options) list.append(this.renderOption(option, currentVersion, currentFamily, status, list));
  }

  private renderOption(
    option: MiniAppExplainerModelOption,
    currentVersion: string,
    currentFamily: 'v3' | 'v4',
    status: HTMLElement,
    list: HTMLElement,
  ): HTMLElement {
    const card = document.createElement('article');
    card.style.cssText = 'border:1px solid var(--border-color,rgba(120,130,120,.3));border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:8px;';
    const top = document.createElement('div');
    top.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';
    const name = document.createElement('strong');
    name.textContent = (option.family === 'v4' ? 'V4 实验模型 ' : 'V3 模型 ') + 'v' + option.version;
    const state = document.createElement('span');
    const isCurrent = option.version === currentVersion && (option.family ?? 'v3') === currentFamily;
    state.textContent = isCurrent ? '当前使用' : (option.family === 'v4' ? '实验候选' : (option.generalizationQualified ? '泛化已达标' : '候选模型'));
    state.style.cssText = 'font-size:11px;color:var(--muted-color,#777);';
    top.append(name, state);

    const metrics = document.createElement('p');
    const parts: string[] = [];
    if (typeof option.benchmarkHeldOutScore === 'number') {
      parts.push(`挑战集主概念准确率 ${this.percent(option.benchmarkHeldOutScore)}（${option.benchmarkProblemCount ?? '?'}题）`);
    } else {
      parts.push(option.challengeStatus === 'not-created' ? '独立挑战集尚未建立' : '挑战集尚无可用评估');
    }
    if (typeof option.trainingHeldOutScore === 'number') {
      parts.push(`留出集 ${this.percent(option.trainingHeldOutScore)}`);
    }
    if (typeof option.trainingExampleCount === 'number') {
      parts.push(`训练样本 ${option.trainingExampleCount}题`);
    }
    if (typeof option.conceptRoleMicroF1 === 'number') {
      parts.push(`概念角色 F1 ${this.percent(option.conceptRoleMicroF1)}`);
    }
    if (typeof option.primaryConceptAccuracy === 'number') {
      parts.push(`主要概念准确率 ${this.percent(option.primaryConceptAccuracy)}`);
    }
    if (typeof option.challengeConceptRoleMicroF1 === 'number') {
      parts.push(`挑战集概念角色 F1 ${this.percent(option.challengeConceptRoleMicroF1)}`);
    }
    if (typeof option.developmentProblemCount === 'number') {
      parts.push(`开发集 ${option.developmentProblemCount}题`);
    }
    if (option.family === 'v4') parts.push('仅预测棋理概念/角色，变化因果仍需规则与教师核验');
    metrics.textContent = parts.join(' · ');
    metrics.style.cssText = 'margin:0;color:var(--muted-color,#777);font-size:12px;line-height:1.5;';

    const bottom = document.createElement('div');
    bottom.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';
    const date = document.createElement('span');
    date.textContent = option.createdAt ? new Date(option.createdAt).toLocaleString() : '归档模型';
    date.style.cssText = 'font-size:11px;color:var(--muted-color,#888);';
    const button = this.makeButton(isCurrent ? '正在使用' : '下载并装载', isCurrent);
    button.addEventListener('click', async () => {
      button.disabled = true;
      button.textContent = '下载、校验并装载中……';
      status.textContent = `正在装载 v${option.version}，完成前继续保留当前模型。`;
      try {
        const model = await this.service.selectModel(option.version, option.family ?? 'v3');
        this.onSelected(model);
        status.textContent = `已成功装载：v${model.version}`;
        const refreshed = await this.service.listModels();
        const selectedStatus = await this.service.status();
        list.replaceChildren();
        for (const item of refreshed) list.append(this.renderOption(item, model.version, selectedStatus.family ?? 'v3', status, list));
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : String(error);
        button.disabled = false;
        button.textContent = '重试装载';
      }
    });
    bottom.append(date, button);
    card.append(top, metrics, bottom);
    return card;
  }

  private percent(value: number): string {
    return `${(value * 100).toFixed(1)}%`;
  }

  private makeButton(label: string, disabled: boolean): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.disabled = disabled;
    button.style.cssText = 'border:1px solid var(--border-color,rgba(120,130,120,.4));border-radius:8px;padding:7px 11px;background:var(--button-bg,#f4f4f4);color:inherit;font-size:12px;cursor:pointer;';
    return button;
  }

  close(): void {
    this.dialog?.close();
    this.dialog?.remove();
    this.dialog = null;
  }
}
