/**
 * ChatPage 的纯展示工具与分类规则。
 * 不依赖 DOM、页面状态或具体服务，便于独立测试和复用。
 */

/**
 * 扩展资源分类（面板筛选用）—— 纯展示逻辑，集中在独立工具模块：
 * 长驻 vite dev 对「新建 .ts」的 import 解析有缓存坑（TOOLS.md 2026-11-17），
 * 改已存在文件则能被 HMR 感知。取值与 weiqi-assets 的
 * scripts/validate.mjs KNOWN_CATEGORIES、两份 registry 的 category 标注三处同步。
 *
 * 标签来源（项目铁律：每个常数都要能说清出处，不拟合、不抄来路不明的值）：
 * 1. 资源清单显式 category —— 人工业务标注，唯一事实源；
 * 2. 缺省按现有稳定字段兜底推导：插件 pointId 是 PLUGIN_SPECS 的注册键，
 *    技能 id 第一段是发布方给资源分组的命名空间（stock.* / puzzle.* …），
 *    映射逐条写在下表里，可复算、可争议；
 * 3. 都推不出 → 「未分类」，绝不把未知资源硬塞进某个类。
 * 纯展示：不参与安装 / 兼容 / 激活判定，也不进 LLM 提示词。
 */
export const EXTENSION_CATEGORIES = [
  '排名', '算子', '提示词', '围棋', '财经', '搜索', '生活', '开发', '未分类',
] as const;
export type ExtensionCategory = (typeof EXTENSION_CATEGORIES)[number];

/** 「全部」哨兵：不是分类，不会出现在资源上；默认筛选值 */
export const LAST_SESSION_KEY = 'chat:lastSessionId';

export const CATEGORY_ALL = '__all__' as const;
export type CategoryFilter = ExtensionCategory | typeof CATEGORY_ALL;

/** 插件扩展点 → 中文分类；键 = domain/plugin/types.ts 的 PLUGIN_SPECS 注册键 */
const PLUGIN_POINT_CATEGORY: Readonly<Record<string, ExtensionCategory>> = {
  ranking: '排名',
  'workflow-operator': '算子',
  prompt: '提示词',
};
/** 技能 id 第一段 → 中文分类；键 = weiqi-assets 官方清单实际出现的命名空间 */
const SKILL_NS_CATEGORY: Readonly<Record<string, ExtensionCategory>> = {
  puzzle: '围棋', play: '围棋', player: '围棋',
  stock: '财经',
  weather: '生活', user: '生活', calendar: '生活',
  tavily: '搜索', search: '搜索',
  admin: '开发',
};

/** 显式 category 归一：去空白、必须落在白名单，否则当没写（走兜底） */
export function normalizeCategory(raw: unknown): ExtensionCategory | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return (EXTENSION_CATEGORIES as readonly string[]).includes(trimmed)
    ? trimmed as ExtensionCategory
    : undefined;
}
/** 插件：优先清单标注，缺省按 pointId 推导 */
export function pluginCategory(pointId: string | undefined, explicit?: string): ExtensionCategory {
  const declared = normalizeCategory(explicit);
  if (declared !== undefined) return declared;
  if (pointId !== undefined) {
    const derived = PLUGIN_POINT_CATEGORY[pointId];
    if (derived !== undefined) return derived;
  }
  return '未分类';
}
/** 小程序：优先使用 manifest / registry 的显式分类，缺省归入未分类。 */
export function miniAppCategory(explicit?: string): ExtensionCategory {
  return normalizeCategory(explicit) ?? '未分类';
}

/** 技能：优先清单标注，缺省按 id 第一段（命名空间）推导 */
export function skillCategory(id: string, explicit?: string): ExtensionCategory {
  const declared = normalizeCategory(explicit);
  if (declared !== undefined) return declared;
  const ns = id.split('.')[0] ?? '';
  return SKILL_NS_CATEGORY[ns] ?? '未分类';
}

/** 普通长文本的自动附件阈值；表格粘贴不受此阈值限制。 */
export const LARGE_INPUT_TEXT_THRESHOLD = 1_000;

export type PastedTableFormat = 'csv' | 'tsv';

/**
 * 识别剪贴板中的规则表格：列数一致且至少两列，并要求表头含常见字段名，
 * 或至少三行数据。CSV 引号内的逗号不计作分隔符。
 */
export function detectPastedTableFormat(value: string): PastedTableFormat | null {
  const lines = value.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length < 2) return null;
  const headerPattern = /姓名|棋手|黑方|白方|执黑|执白|黑棋|白棋|对手|对阵|台次|桌号|轮次|组别|积分|大分|排名|编号|棋号|player|black|white|round|board|table|score|name/i;
  const hasHeader = headerPattern.test(lines[0]!);
  const countFields = (line: string, delimiter: string): number => {
    let count = 1;
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i]!;
      if (char === '"') {
        if (quoted && line[i + 1] === '"') i++;
        else quoted = !quoted;
      } else if (char === delimiter && !quoted) count++;
    }
    return count;
  };
  for (const [delimiter, format] of [[ '\t', 'tsv' ], [ ',', 'csv' ]] as const) {
    const counts = lines.map((line) => countFields(line, delimiter));
    if (counts[0]! >= 2 && counts.every((count) => count === counts[0]) && (hasHeader || lines.length >= 3)) {
      return format;
    }
  }
  return null;
}

/** 页面统一时间格式，供历史、记忆等面板复用。 */
export function formatChatPageTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 将用户内容安全编码为 HTML 文本。 */
export function escapeChatPageHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
