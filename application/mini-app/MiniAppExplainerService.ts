import { createExplainer, type ExplainerModelInfo, type ExplainerProblem } from '@weiqi/explainer';

export interface MiniAppExplainerResult {
  understanding: Record<string, unknown>;
  model: ExplainerModelInfo;
}

export class MiniAppExplainerService {
  private readonly explainer = createExplainer({
    assetBaseUrl: '/weiqi-explainer/',
    maxTokens: 4096,
  });

  async status(): Promise<{ available: boolean; model?: ExplainerModelInfo; error?: string }> {
    try {
      const model = await this.explainer.initialize();
      return { available: true, model };
    } catch (error) {
      return {
        available: false,
        error: error instanceof Error ? error.message : '实验说题模型暂不可用',
      };
    }
  }

  async analyze(problem: ExplainerProblem): Promise<MiniAppExplainerResult> {
    const result = await this.explainer.infer(problem);
    const understandingModel = result.understanding['model'];
    const model = {
      ...result.model,
      ...(understandingModel && typeof understandingModel === 'object'
        ? understandingModel as Partial<ExplainerModelInfo>
        : {}),
    };
    return { understanding: result.understanding, model };
  }

  async dispose(): Promise<void> {
    await this.explainer.dispose();
  }
}
