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

const CATALOG_URL = 'https://raw.githubusercontent.com/zhangbin2025/weiqi-evolution/main/models/catalog-v3.json';
const V4_CATALOG_URL = 'https://raw.githubusercontent.com/zhangbin2025/weiqi-evolution/main/models/catalog-v4.json';

function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let index = 0; index < 3; index++) {
    const leftPart = left[index] ?? 0;
    const rightPart = right[index] ?? 0;
    if (leftPart !== rightPart) return leftPart - rightPart;
  }
  return 0;
}

export async function listMiniAppExplainerModels(
  fetcher: typeof fetch = fetch,
): Promise<MiniAppExplainerModelOption[]> {
  const [v3Response, v4Response] = await Promise.all([
    fetcher(CATALOG_URL, { cache: 'no-store' }).catch(() => null),
    fetcher(V4_CATALOG_URL, { cache: 'no-store' }).catch(() => null),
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
            && typeof item.modelType === 'string'
            && /^rule-conditioned-(?:attention-|branch-consistent-)?sequence-purpose-classifier$/.test(item.modelType)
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
      ? compareVersions(b.version, a.version)
      : b.version.localeCompare(a.version);
  });
}
