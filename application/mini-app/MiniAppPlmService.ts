import { createPlm, type PlmInstance, type PlmModelInfo, type PlmProblem } from '@weiqi/plm';

const MODEL_ASSET_ROOT = 'https://raw.githubusercontent.com/zhangbin2025/weiqi-plm/main/models/plm-v4-purpose/current/';

export class MiniAppPlmService {
  private plm: PlmInstance | null = null;
  private currentModel: PlmModelInfo | null = null;
  private loading: Promise<void> | null = null;
  private activeInferences = 0;

  private async createModel(): Promise<{ plm: PlmInstance; model: PlmModelInfo }> {
    const plm = createPlm({ assetBaseUrl: MODEL_ASSET_ROOT });
    try {
      const model = await plm.initialize();
      if (model.modelId !== 'weiqi-plm-v4-purpose' || !model.version.startsWith('plm-v4-purpose-')
        || model.featureCount !== 191 || model.conceptCount !== 34) {
        throw new Error('下载的不是 PLM V4 Purpose 模型');
      }
      return { plm, model };
    } catch (error) {
      await plm.dispose().catch(() => undefined);
      throw error;
    }
  }

  private async ensureLoaded(): Promise<void> {
    if (this.plm && this.currentModel) return;
    if (this.loading) return this.loading;
    const loading = (async () => {
      const loaded = await this.createModel();
      this.plm = loaded.plm;
      this.currentModel = loaded.model;
    })();
    this.loading = loading;
    try { await loading; }
    finally { if (this.loading === loading) this.loading = null; }
  }

  async status(): Promise<{ available: boolean; model?: PlmModelInfo; error?: string }> {
    try {
      await this.ensureLoaded();
      return { available: true, model: this.currentModel! };
    } catch (error) {
      return { available: false, error: error instanceof Error ? error.message : 'PLM模型暂不可用' };
    }
  }

  async selectModel(): Promise<PlmModelInfo> {
    if (this.activeInferences > 0) throw new Error('PLM正在分析棋局，请稍后再装载');
    if (this.loading) await this.loading;
    const loaded = await this.createModel();
    const previous = this.plm;
    this.plm = loaded.plm;
    this.currentModel = loaded.model;
    if (previous) await previous.dispose();
    return loaded.model;
  }

  async analyze(problem: PlmProblem): Promise<{ understanding: Record<string, unknown>; model: PlmModelInfo }> {
    await this.ensureLoaded();
    const active = this.plm;
    if (!active) throw new Error('PLM模型尚未装载');
    this.activeInferences++;
    try {
      const isolated: PlmProblem = {
        ...problem,
        stones: problem.stones.map(stone => ({ ...stone })),
        variations: problem.variations.map(variation => ({
          ...variation,
          moves: variation.moves.map(move => ({ ...move })),
        })),
      };
      const snapshot = JSON.stringify(isolated);
      const result = await active.infer(isolated);
      if (JSON.stringify(isolated) !== snapshot) throw new Error('PLM推理修改了输入棋盘或变化，已中止本次分析');
      return result;
    } finally {
      this.activeInferences--;
    }
  }

  async dispose(): Promise<void> {
    if (this.loading) await this.loading.catch(() => undefined);
    const current = this.plm;
    this.plm = null;
    this.currentModel = null;
    if (current) await current.dispose();
  }
}
