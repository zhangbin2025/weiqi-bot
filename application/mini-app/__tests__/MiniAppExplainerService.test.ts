import { afterEach, describe, expect, it, vi } from 'vitest';
import { listMiniAppExplainerModels } from '../MiniAppExplainerCatalog';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('MiniAppExplainerService model catalog', () => {
  it('lists legacy, attention, and branch-consistent V4 candidates while keeping runtime families distinct', async () => {
    const responses = [
      new Response(JSON.stringify({
        schemaVersion: '1.0.0',
        modelId: 'weiqi-explainer',
        models: [{
          version: '0.3.102',
          runId: '20261230T063900000000Z-abcd1234',
          generalizationQualified: true,
        }],
      }), { status: 200 }),
      new Response(JSON.stringify({
        schemaVersion: '1.0.0',
        modelId: 'weiqi-explainer-v4-purpose',
        models: [
          {
            version: '0.5.23-purpose-eye-focused-loss-r53069506453',
            modelType: 'rule-conditioned-branch-consistent-sequence-purpose-classifier',
            experimental: true,
            createdAt: '2027-01-01T01:36:46Z',
          },
          {
            version: '0.5.16-purpose-branch-consistent-r52957286788',
            modelType: 'rule-conditioned-branch-consistent-sequence-purpose-classifier',
            experimental: true,
            createdAt: '2026-12-31T11:39:19Z',
          },
          {
            version: '0.5.15-purpose-attention-sequence-r52944817028',
            modelType: 'rule-conditioned-attention-sequence-purpose-classifier',
            experimental: true,
            createdAt: '2026-12-31T10:18:57Z',
          },
          {
            version: '0.5.14-purpose-tactical-rule-facts-r52943505827',
            modelType: 'rule-conditioned-sequence-purpose-classifier',
            experimental: true,
            createdAt: '2026-12-31T10:03:09Z',
          },
          {
            version: '0.5.17-purpose-unknown-r52999999999',
            modelType: 'unrecognized-model-family',
            experimental: true,
            createdAt: '2026-12-31T12:00:00Z',
          },
        ],
      }), { status: 200 }),
    ];
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
      const response = responses.shift();
      if (!response) throw new Error('Unexpected catalog request');
      return response;
    });

    const options = await listMiniAppExplainerModels(fetcher as unknown as typeof fetch);
    const v4 = options.filter(option => option.family === 'v4');

    expect(v4.map(option => option.version)).toEqual([
      '0.5.23-purpose-eye-focused-loss-r53069506453',
      '0.5.16-purpose-branch-consistent-r52957286788',
      '0.5.15-purpose-attention-sequence-r52944817028',
      '0.5.14-purpose-tactical-rule-facts-r52943505827',
    ]);
    expect(options.at(-1)?.family).toBe('v3');
    expect(options.at(-1)?.version).toBe('0.3.102');
  });});
