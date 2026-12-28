import { createExplainer, type ExplainerInstance, type ExplainerModelInfo, type ExplainerProblem } from '@weiqi/explainer';

const CATALOG_URL = 'https://raw.githubusercontent.com/zhangbin2025/weiqi-evolution/main/models/catalog-v3.json';
const MODEL_ASSET_ROOT = 'https://raw.githubusercontent.com/zhangbin2025/weiqi-evolution/main/';
const DEFAULT_VERSION = '0.3.37';
const SELECTED_VERSION_KEY = 'weiqi-explainer-selected-version-v3';

export interface MiniAppExplainerModelOption {
  version: string;
  runId: string;
  createdAt?: string;
  trainingHeldOutScore?: number | null;
  trainingExampleCount?: number | null;
  benchmarkHeldOutScore?: number | null;
  benchmarkProblemCount?: number | null;
  generalizationQualified?: boolean;
  promotionStatus?: string;
  localFallback?: boolean;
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

  private readSelectedVersion(): string {
    try { return localStorage.getItem(SELECTED_VERSION_KEY) || DEFAULT_VERSION; }
    catch { return DEFAULT_VERSION; }
  }

  private saveSelectedVersion(version: string): void {
    try { localStorage.setItem(SELECTED_VERSION_KEY, version); }
    catch { /* Model selection still applies for this page session. */ }
  }

  async listModels(): Promise<MiniAppExplainerModelOption[]> {
    try {
      const response = await fetch(CATALOG_URL, { cache: 'no-store' });
      if (!response.ok) throw new Error(`模型目录读取失败（${response.status}）`);
      const catalog = await response.json() as ModelCatalog;
      if (catalog.schemaVersion !== '1.0.0' || catalog.modelId !== 'weiqi-explainer' || !Array.isArray(catalog.models)) {
        throw new Error('模型目录格式不受支持');
      }
      return catalog.models
        .filter(item => typeof item.version === 'string'
          && /^\\d+\\.\\d+\\.\\d+$/.test(item.version)
          && typeof item.runId === 'string'
          && /^\\d{8}T\\d{12}Z-[a-f0-9]{8}$/i.test(item.runId))
        .sort((a, b) => this.compareVersions(b.version, a.version));
    } catch (error) {
      console.warn('读取V3模型目录失败，暂时使用内置兼容模型：', error);
      return [{
        version: DEFAULT_VERSION,
        runId: 'local',
        localFallback: true,
        promotionStatus: 'candidate',
      }];
    }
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
    if (option.localFallback || option.runId === 'local') return '/weiqi-explainer/';
    return `${MODEL_ASSET_ROOT}models/candidates-v3/${option.runId}/onnx/`;
  }

  private async createModel(option: MiniAppExplainerModelOption): Promise<{
    explainer: ExplainerInstance;
    model: ExplainerModelInfo;
  }> {
    const explainer = createExplainer({ assetBaseUrl: this.assetBaseUrl(option), maxTokens: 4096 });
    try {
      const model = await explainer.initialize();
      if (model.version !== option.version) {
        throw new Error(`模型版本不匹配：目录为 ${option.version}，实际文件为 ${model.version}`);
      }
      return { explainer, model };
    } catch (error) {
      await explainer.dispose().catch(() => undefined);
      if (option.version === DEFAULT_VERSION && !option.localFallback) {
        return this.createModel({ ...option, runId: 'local', localFallback: true });
      }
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
    const options = await this.listModels();
    const requested = this.readSelectedVersion();
    const selected = options.find(item => item.version === requested)
      ?? options.find(item => item.version === DEFAULT_VERSION)
      ?? options[0];
    if (!selected) throw new Error('模型目录中没有可用模型');
    try {
      const loaded = await this.createModel(selected);
      this.explainer = loaded.explainer;
      this.currentModel = loaded.model;
      if (selected.version !== requested) this.saveSelectedVersion(selected.version);
    } catch (error) {
      if (selected.version === DEFAULT_VERSION) throw error;
      const fallback = options.find(item => item.version === DEFAULT_VERSION);
      if (!fallback) throw error;
      const loaded = await this.createModel(fallback);
      this.explainer = loaded.explainer;
      this.currentModel = loaded.model;
      this.saveSelectedVersion(fallback.version);
    }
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
      this.saveSelectedVersion(version);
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
