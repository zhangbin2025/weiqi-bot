import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MiniAppPlmService } from '../MiniAppPlmService';

const { createPlmMock } = vi.hoisted(() => ({ createPlmMock: vi.fn() }));
vi.mock('@weiqi/plm', () => ({ createPlm: createPlmMock }));

const model = {
  modelId: 'weiqi-plm-v4-purpose' as const,
  version: 'plm-v4-purpose-test',
  conceptCount: 34,
  featureCount: 191,
};

function runtime() {
  const instance = {
    initialize: vi.fn(async () => model),
    infer: vi.fn(async (problem: { problemId: string }) => ({
      understanding: {
        schemaVersion: '4.0.0', problemId: problem.problemId, primaryConcept: '做眼',
        variationAnalyses: [{
          variationId: 'correct', assessment: 'unresolved',
          modelHypothesis: { primaryConcept: '做眼', variationOutcome: 'works', variationOutcomeConfidence: 0.91 },
        }],
      },
      model,
    })),
    dispose: vi.fn(async () => {}),
  };
  createPlmMock.mockReturnValue(instance);
  return instance;
}

const problem = {
  problemId: 'p-1',
  boardSize: 9 as const,
  nextPlayer: 'black' as const,
  stones: [{ x: 2, y: 2, color: 'black' as const }],
  difficulty: '15K',
  variations: [{
    id: 'correct',
    role: 'correct' as const,
    moves: [{ color: 'black' as const, kind: 'play' as const, x: 3, y: 3 }],
  }],
};

describe('MiniAppPlmService', () => {
  beforeEach(() => createPlmMock.mockReset());

  it('loads the formal PLM model for status and inference', async () => {
    const plm = runtime();
    const service = new MiniAppPlmService();
    await expect(service.status()).resolves.toEqual({ available: true, model });
    expect(createPlmMock).toHaveBeenCalledWith({
      assetBaseUrl: 'https://raw.githubusercontent.com/zhangbin2025/weiqi-plm/main/models/plm-v4-purpose/current/',
    });
    const input = structuredClone(problem);
    const result = await service.analyze(input);
    expect(result.understanding).toMatchObject({
      schemaVersion: '4.0.0', problemId: 'p-1', primaryConcept: '做眼',
      variationAnalyses: [{
        variationId: 'correct',
        modelHypothesis: { primaryConcept: '做眼', variationOutcome: 'works', variationOutcomeConfidence: 0.91 },
      }],
    });
    expect(plm.infer).toHaveBeenCalledWith(problem);
    expect(input).toEqual(problem);
    await service.dispose();
  });

  it('rejects legacy or dimension-mismatched concept models', async () => {
    const plm = runtime();
    plm.initialize.mockResolvedValueOnce({ ...model, featureCount: 59 });
    const service = new MiniAppPlmService();
    await expect(service.status()).resolves.toMatchObject({
      available: false,
      error: '下载的不是 PLM V4 Purpose 模型',
    });
    expect(plm.dispose).toHaveBeenCalled();
  });

  it('rejects reloading while an inference is active', async () => {
    const plm = runtime();
    let finish!: (value: { understanding: Record<string, unknown>; model: typeof model }) => void;
    plm.infer.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const service = new MiniAppPlmService();
    const inference = service.analyze(problem);
    await vi.waitFor(() => expect(plm.infer).toHaveBeenCalled());
    await expect(service.selectModel()).rejects.toThrow('PLM正在分析棋局');
    finish({ understanding: {}, model });
    await inference;
    await service.dispose();
  });
});
