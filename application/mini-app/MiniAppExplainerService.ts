import { createExplainer, createExplainerV4, type ExplainerInstance, type ExplainerModelInfo, type ExplainerProblem } from '@weiqi/explainer';

const CATALOG_URL = 'https://raw.githubusercontent.com/zhangbin2025/weiqi-evolution/main/models/catalog-v3.json';
const V4_CATALOG_URL = 'https://raw.githubusercontent.com/zhangbin2025/weiqi-evolution/main/models/catalog-v4.json';
const MODEL_ASSET_ROOT = 'https://raw.githubusercontent.com/zhangbin2025/weiqi-evolution/main/';
const SELECTED_VERSION_KEY = 'weiqi-explainer-selected-version-v3';

export interface MiniAppExplainerModelOption {
  version: string;
  runId?: string;
  family?: 'v3' | 'v4';
  modelType?: string;
  experimental?: boolean;
  createdAt?: string;
  trainingHeldOutScore?: number | null;
  trainingExampleCount?: number | null;
  developmentProblemCount?: number | null;
  conceptRoleMicroF1?: number | null;
  primaryConceptAccuracy?: number | null;
  challengeConceptRoleMicroF1?: number | null;
  challengeStatus?: string;
  benchmarkHeldOutScore?: number | null;
  benchmarkProblemCount?: number | null;
  generalizationQualified?: boolean;
  promotionStatus?: string;
}

interface ModelCatalog {
  schemaVersion: string;
  modelId: string;
  models: MiniAppExplainerModelOption[];
}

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
    const [v3Response, v4Response] = await Promise.all([
      fetch(CATALOG_URL, { cache: 'no-store' }).catch(() => null),
      fetch(V4_CATALOG_URL, { cache: 'no-store' }).catch(() => null),
    ]);
    const models: MiniAppExplainerModelOption[] = [];
    if (v3Response?.ok) {
      try {
        const catalog = await v3Response.json() as ModelCatalog;
        if (catalog.schemaVersion === '1.0.0' && catalog.modelId === 'weiqi-explainer' && Array.isArray(catalog.models)) {
          models.push(...catalog.models
            .filter(item => typeof item.version === 'string'
              && /^\d+\.\d+\.\d+$/.test(item.version)
              && typeof item.runId === 'string'
              && /^\d{8}T\d{12}Z-[a-f0-9]{8}$/i.test(item.runId))
            .map(item => ({ ...item, family: 'v3' as const })));
        }
      } catch (error) {
        console.warn('读取V3模型目录失败：', error);
      }
    }
    if (v4Response?.ok) {
      try {
        const catalog = await v4Response.json() as ModelCatalog;
        if (catalog.schemaVersion === '1.0.0' && catalog.modelId === 'weiqi-explainer-v4-purpose' && Array.isArray(catalog.models)) {
          models.push(...catalog.models
            .filter(item => typeof item.version === 'string'
              && /^\d+\.\d+\.\d+-purpose-[a-z0-9-]+$/i.test(item.version)
              && item.modelType === 'rule-conditioned-sequence-purpose-classifier'
              && item.experimental === true)
            .map(item => ({ ...item, family: 'v4' as const })));
        }
      } catch (error) {
        console.warn('读取V4模型目录失败：', error);
      }
    }
    return models.sort((a, b) => {
      if (a.family !== b.family) return a.family === 'v4' ? -1 : 1;
      if (a.createdAt && b.createdAt) return b.createdAt.localeCompare(a.createdAt);
      return a.family === 'v3'
        ? this.compareVersions(b.version, a.version)
        : b.version.localeCompare(a.version);
    });
  }

  private compareVersions(a: string, b: string): number {
    const left = a.split('.').map(Number);
    const right = b.split('.').map(Number);
    for (let index = 0; index < 3; index++) {
      const leftPart = left[index] ?? 0;
      const rightPart = right[index] ?? 0;
      if (leftPart !== rightPart) return leftPart - rightPart;
    }
    return 0;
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

  async status(): Promise<{ available: boolean; model?: ExplainerModelInfo; error?: string }> {
    try {
      if (this.switching) await this.switching;
      await this.ensureLoaded();
      if (!this.currentModel) throw new Error('结构化理解模型尚未装载');
      return { available: true, model: this.currentModel };
    } catch (error) {
      return {
        available: false,
        error: error instanceof Error ? error.message : '实验说题模型暂不可用',
      };
    }
  }

  async selectModel(version: string): Promise<ExplainerModelInfo> {
    if (this.activeInferences > 0) throw new Error('当前正在进行说题推理，请稍后再切换模型');
    if (this.loading) await this.loading;
    if (this.switching) await this.switching;
    const operation = (async () => {
      const options = await this.listModels();
      const option = options.find(item => item.version === version);
      if (!option) throw new Error(`模型版本 ${version} 不在可用目录中`);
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
      const result = await active.infer(problem);
      const understandingModel = result.understanding['model'];
      const model = {
        ...result.model,
        ...(understandingModel && typeof understandingModel === 'object'
          ? understandingModel as Partial<ExplainerModelInfo>
          : {}),
      };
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
