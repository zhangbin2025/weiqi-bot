import { afterEach, describe, expect, it, vi } from 'vitest';
import { MiniAppExplainerService } from '../MiniAppExplainerService';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('MiniAppExplainerService model catalog', () => {
  it('lists V3 and V4 candidates while keeping their runtime families distinct', async () => {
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
        models: [{
          version: '0.5.7-purpose-connection-facts-r52696119747',
          modelType: 'rule-conditioned-sequence-purpose-classifier',
          experimental: true,
          createdAt: '2026-12-30T06:39:00Z',
          conceptRoleMicroF1: 0.3762,
          primaryConceptAccuracy: 0.7368,
        }],
      }), { status: 200 }),
    ];
    vi.stubGlobal('fetch', vi.fn(async () => responses.shift()));

    const options = await new MiniAppExplainerService().listModels();

    expect(options).toHaveLength(2);
    expect(options[0].family).toBe('v4');
    expect(options[0].experimental).toBe(true);
    expect(options[0].version).toContain('-purpose-');
    expect(options[1].family).toBe('v3');
    expect(options[1].version).toBe('0.3.102');
  });
});
