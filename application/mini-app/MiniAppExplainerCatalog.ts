export interface MiniAppExplainerModelOption {
  version: string;
  family?: 'v4';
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

const CATALOG_URL = 'https://raw.githubusercontent.com/zhangbin2025/weiqi-plm/main/models/catalog-v4.json';

export async function listMiniAppExplainerModels(
  fetcher: typeof fetch = fetch,
): Promise<MiniAppExplainerModelOption[]> {
  const response = await fetcher(CATALOG_URL, { cache: 'no-store' }).catch(() => null);
  if (!response?.ok) return [];
  try {
    const catalog = await response.json() as ModelCatalog;
    if (catalog.schemaVersion !== '1.0.0'
      || catalog.modelId !== 'weiqi-explainer-v4-purpose'
      || !Array.isArray(catalog.models)) return [];
    return catalog.models
      .filter(item => typeof item.version === 'string'
        && /^\d+\.\d+\.\d+-purpose-[a-z0-9-]+$/i.test(item.version)
        && item.modelType === 'rule-conditioned-branch-consistent-sequence-purpose-classifier'
        && item.experimental === true)
      .map(item => ({ ...item, family: 'v4' as const }))
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  } catch (error) {
    console.warn('读取PLM模型目录失败：', error);
    return [];
  }
}
