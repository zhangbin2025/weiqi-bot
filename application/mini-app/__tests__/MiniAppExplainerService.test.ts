import { afterEach, describe, expect, it, vi } from 'vitest';
import { listMiniAppExplainerModels } from '../MiniAppExplainerCatalog';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('MiniAppExplainerService model catalog', () => {
  it('loads the single current V4 candidate from the PLM repository', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      schemaVersion: '1.0.0',
      modelId: 'weiqi-explainer-v4-purpose',
      models: [{
        version: '0.5.23-purpose-eye-focused-loss-r53069506453',
        modelType: 'rule-conditioned-branch-consistent-sequence-purpose-classifier',
        experimental: true,
        createdAt: '2027-01-01T01:36:46Z',
        generalizationQualified: false,
        promotionStatus: 'experimental-not-qualified',
      }],
    }), { status: 200 }));

    const options = await listMiniAppExplainerModels(fetcher as unknown as typeof fetch);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(
      'https://raw.githubusercontent.com/zhangbin2025/weiqi-plm/main/models/catalog-v4.json',
      { cache: 'no-store' },
    );
    expect(options).toHaveLength(1);
    expect(options[0]).toMatchObject({
      family: 'v4',
      version: '0.5.23-purpose-eye-focused-loss-r53069506453',
      experimental: true,
      generalizationQualified: false,
      promotionStatus: 'experimental-not-qualified',
    });
  });
});
