import { createExplainer, createExplainerV4, type ExplainerInstance, type ExplainerModelInfo, type ExplainerProblem } from '@weiqi/explainer';
import { listMiniAppExplainerModels, type MiniAppExplainerModelOption } from './MiniAppExplainerCatalog';
export type { MiniAppExplainerModelOption } from './MiniAppExplainerCatalog';

const MODEL_ASSET_ROOT = 'https://raw.githubusercontent.com/zhangbin2025/weiqi-evolution/main/';
const SELECTED_VERSION_KEY = 'weiqi-explainer-selected-version-v3';

export interface MiniAppExplainerResult {
  understanding: Record<string, unknown>;
  model: ExplainerModelInfo;
}

export class MiniAppExplainerService {
  private explainer: ExplainerInstance | null = null;
  private currentModel: ExplainerModelInfo | null = null;
  private activeInferences = 0;
  private loading: Promise<void> | null = null;
  private switching: Promise<void> | null = null;

  private readSelectedVersion(): string | null {
    try { return localStorage.getItem(SELECTED_VERSION_KEY); }
    catch { return null; }
  }

  private saveSelectedVersion(version: string, family: 'v3' | 'v4' = 'v3'): void {
    try { localStorage.setItem(SELECTED_VERSION_KEY, family + ':' + version); }
    catch { /* Model selection still applies for this page session. */ }
  }

  async listModels(): Promise<MiniAppExplainerModelOption[]> {
    return listMiniAppExplainerModels();
  }

  private assetBaseUrl(option: MiniAppExplainerModelOption): string {
    return option.family === 'v4'
      ? `${MODEL_ASSET_ROOT}models/candidates-v4/${option.version}/onnx/`
      : `${MODEL_ASSET_ROOT}models/candidates-v3/${option.runId}/onnx/`;
  }

  private async createModel(option: MiniAppExplainerModelOption): Promise<{
    explainer: ExplainerInstance;
    model: ExplainerModelInfo;
  }> {
    // The V4 runtime and its accepted manifest architectures are supplied by weiqi-evolution at build time.
    const explainer = option.family === 'v4'
      ? createExplainerV4({ assetBaseUrl: this.assetBaseUrl(option) })
      : createExplainer({ assetBaseUrl: this.assetBaseUrl(option), maxTokens: 4096 });
    try {
      const model = await explainer.initialize();
      if (model.version !== option.version) {
        throw new Error(`模型版本不匹配：目录为 ${option.version}，实际文件为 ${model.version}`);
      }
      return { explainer, model };
    } catch (error) {
      await explainer.dispose().catch(() => undefined);
      throw error;
    }
  }

  private async ensureLoaded(): Promise<void> {
    if (this.explainer && this.currentModel) return;
    if (this.loading) return this.loading;
    const loading = this.loadSelectedModel();
    this.loading = loading;
    try {
      await loading;
    } finally {
      if (this.loading === loading) this.loading = null;
    }
  }

  private async loadSelectedModel(): Promise<void> {
    const stored = this.readSelectedVersion();
    if (!stored) throw new Error('请先从模型版本列表中选择并下载装载模型');
    const [family, requested] = stored.includes(':') ? stored.split(':', 2) : ['v3', stored];
    const options = await this.listModels();
    const selected = options.find(item => item.family === family && item.version === requested);
    if (!selected) throw new Error(`已选模型 v${requested} 不在在线目录中，请重新选择版本`);
    const loaded = await this.createModel(selected);
    this.explainer = loaded.explainer;
    this.currentModel = loaded.model;
  }

  async status(): Promise<{ available: boolean; model?: ExplainerModelInfo; family?: 'v3' | 'v4'; error?: string }> {
    try {
      if (this.switching) await this.switching;
      await this.ensureLoaded();
      if (!this.currentModel) throw new Error('结构化理解模型尚未装载');
      const stored = this.readSelectedVersion() ?? '';
      const family = stored.startsWith('v4:') ? 'v4' : 'v3';
      return { available: true, model: this.currentModel, family };
    } catch (error) {
      return {
        available: false,
        error: error instanceof Error ? error.message : '实验说题模型暂不可用',
      };
    }
  }

  async selectModel(version: string, family: 'v3' | 'v4' = 'v3'): Promise<ExplainerModelInfo> {
    if (this.activeInferences > 0) throw new Error('当前正在进行说题推理，请稍后再切换模型');
    if (this.loading) await this.loading;
    if (this.switching) await this.switching;
    const operation = (async () => {
      const options = await this.listModels();
      const option = options.find(item => item.version === version && (item.family ?? 'v3') === family);
      if (!option) throw new Error(`${family.toUpperCase()} 模型版本 ${version} 不在可用目录中`);
      const loaded = await this.createModel(option);
      const previous = this.explainer;
      this.explainer = loaded.explainer;
      this.currentModel = loaded.model;
      this.saveSelectedVersion(version, option.family ?? 'v3');
      if (previous) await previous.dispose();
      return loaded.model;
    })();
    this.switching = operation.then(() => undefined);
    try {
      return await operation;
    } finally {
      this.switching = null;
    }
  }

  async analyze(problem: ExplainerProblem): Promise<MiniAppExplainerResult> {
    if (this.switching) await this.switching;
    await this.ensureLoaded();
    const active = this.explainer;
    if (!active) throw new Error('结构化理解模型尚未装载');
    this.activeInferences++;
    try {
      // The inference package must not mutate the caller's board or variation data.
      // Keep a private snapshot so saved puzzle records remain byte-for-byte aligned
      // with the board that was submitted for analysis.
      const isolatedProblem: ExplainerProblem = {
        ...problem,
        stones: problem.stones.map(stone => ({ ...stone })),
        variations: problem.variations.map(variation => ({
          ...variation,
          moves: variation.moves.map(move => ({ ...move })),
        })),
      };
      const inputSnapshot = JSON.stringify(isolatedProblem);
      const result = await active.infer(isolatedProblem);
      if (JSON.stringify(isolatedProblem) !== inputSnapshot) {
        throw new Error('围棋解释器修改了输入棋盘或变化，已中止本次分析以避免题目记录与规则事实不一致');
      }
      const understandingModel = result.understanding['model'];
      const model = {
        ...result.model,
        ...(understandingModel && typeof understandingModel === 'object'
          ? understandingModel as Partial<ExplainerModelInfo>
          : {}),
      };
      if (String(model.modelId || '').includes('v4')) {
        const verifiedFacts = result.understanding['verifiedVariationFacts'];
        if (!Array.isArray(verifiedFacts)) {
          throw new Error('V4解释器未返回逐变化规则事实，已停止说题以避免无规则依据的输出');
        }
        for (const fact of verifiedFacts) {
          if (!fact || typeof fact !== 'object') {
            throw new Error('V4规则事实格式无效');
          }
          const record = fact as Record<string, unknown>;
          if (typeof record['replayStatus'] !== 'string' || !Array.isArray(record['steps'])) {
            throw new Error('V4规则事实缺少变化回放状态或逐手记录');
          }
          if (record['replayStatus'] === 'legal') {
            if (!Array.isArray(record['unreturnableConnections']) || !Array.isArray(record['snapbackSequences'])) {
              throw new Error('V4规则事实缺少接不归或扑后反提核验字段');
            }
            if (!Array.isArray(record['netSequenceEvidence'])) {
              throw new Error('V4规则事实缺少逐变化枷吃序列核验证据');
            }
            if ((record['steps'] as unknown[]).some(step =>
              !step || typeof step !== 'object'
              || !Array.isArray((step as Record<string, unknown>)['netCaptureCandidates']))) {
              throw new Error('V4规则事实缺少逐手枷吃候选字段');
            }
          }
        }
      }
      return { understanding: result.understanding, model };
    } finally {
      this.activeInferences--;
    }
  }

  async dispose(): Promise<void> {
    if (this.loading) await this.loading.catch(() => undefined);
    if (this.switching) await this.switching.catch(() => undefined);
    const current = this.explainer;
    this.explainer = null;
    this.currentModel = null;
    if (current) await current.dispose();
  }
}
