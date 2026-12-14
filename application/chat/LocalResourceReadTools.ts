import type { ModelToolDefinition } from '../model/IModelGateway';
import type { ToolKit, ToolOutcome } from './ToolLoop';
import type { PluginArtifactService } from '../plugin/PluginArtifactService';
import type { PluginArtifact } from '../../domain/plugin/types';
import type { UserSkillStore } from '../skill/dev/UserSkillStore';
import type { MiniAppStore } from '../mini-app/MiniAppStore';
import { getPromptText } from '../prompt/PromptManager';
import { getToolPromptSurface } from '../prompt/ToolPromptBundles';

/**
 * 远程角色的本地资源读取适配器。
 * 数据仍由开发角色使用的 PluginArtifactService / UserSkillStore / MiniAppStore 读取；
 * 本模块只负责收窄到自建资源、序列化和分块回传，不持有第二份存储。
 */
export interface LocalResourceReadDeps {
  plugins?: Pick<PluginArtifactService, 'list' | 'get'>;
  skills?: Pick<UserSkillStore, 'list'>;
  miniApps: Pick<MiniAppStore, 'list' | 'get' | 'listFiles' | 'readFile'>;
}

const MAX_OBSERVATION_CHARS = 6_500;
const DEFAULT_CHUNK_LIMIT = 5_000;
const MAX_CHUNK_LIMIT = 5_000;

function parseArgs(argsJson: string): Record<string, unknown> {
  const value: unknown = JSON.parse(argsJson);
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('工具参数必须是 JSON 对象');
  }
  return value as Record<string, unknown>;
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少参数 ${key}`);
  return value.trim();
}

function optionalInteger(args: Record<string, unknown>, key: string, fallback: number): number {
  const value = args[key];
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`参数 ${key} 必须是非负安全整数`);
  }
  return value;
}

function result(observation: string, detail: string): ToolOutcome {
  return { observation, ok: true, detail, preparatory: true };
}

function failure(error: unknown, detail: string): ToolOutcome {
  const reason = error instanceof Error ? error.message : String(error);
  return { observation: `读取本地自建资源失败：${reason}`, ok: false, detail, preparatory: true };
}

function chunkTool(promptId: string, parameters: string[]): ModelToolDefinition {
  return {
    name: promptId.slice('tool.'.length),
    get description() { return getToolPromptSurface(promptId, 'model').description; },
    parameters: {
      type: 'object',
      properties: Object.fromEntries(parameters.map((name) => [name, {
        type: name === 'offset' || name === 'limit' ? 'integer' : 'string',
        get description() { return getToolPromptSurface(promptId, 'model').parameters[name]; },
      }])),
      required: parameters.filter((name) => name === 'id' || name === 'path'),
      additionalProperties: false,
    },
  };
}

/** 不拆开 UTF-16 surrogate pair；offset 与 totalLength 均以 JS 字符串索引计。 */
function safeEnd(text: string, end: number): number {
  if (end > 0 && end < text.length) {
    const current = text.charCodeAt(end);
    const previous = text.charCodeAt(end - 1);
    if (current >= 0xdc00 && current <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff) return end - 1;
  }
  return end;
}

/**
 * 在最终 JSON observation 的实际序列化长度预算内选取最大块。
 * 这样不会依赖 ToolLoop 的 8000 字符兜底裁剪，也能正确处理换行、反斜线和控制字符。
 */
export function createResourceChunk(
  text: string,
  offset: number,
  requestedLimit = DEFAULT_CHUNK_LIMIT,
): { content: string; totalLength: number; offset: number; nextOffset: number; hasMore: boolean } {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length) {
    throw new Error(`offset 必须在 0 到 ${text.length} 之间`);
  }
  if (offset > 0 && offset < text.length
    && text.charCodeAt(offset) >= 0xdc00 && text.charCodeAt(offset) <= 0xdfff
    && text.charCodeAt(offset - 1) >= 0xd800 && text.charCodeAt(offset - 1) <= 0xdbff) {
    throw new Error('offset 不能位于 Unicode 字符的代理项中间');
  }
  if (!Number.isSafeInteger(requestedLimit) || requestedLimit <= 0) {
    throw new Error('limit 必须是正安全整数');
  }
  const cap = Math.min(requestedLimit, MAX_CHUNK_LIMIT);
  let low = 0;
  let high = Math.min(cap, text.length - offset);
  // limit=1 遇到代理对时允许多取一个 UTF-16 code unit，避免 nextOffset 无法前进。 
  if (high > 0 && safeEnd(text, offset + high) === offset) high = Math.min(text.length - offset, high + 1);
  const envelope = (end: number) => ({
    content: text.slice(offset, safeEnd(text, end)),
    totalLength: text.length,
    offset,
    nextOffset: safeEnd(text, end),
    hasMore: safeEnd(text, end) < text.length,
  });
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = envelope(offset + mid);
    if (candidate.nextOffset === offset) low = mid + 1;
    else if (JSON.stringify(candidate).length <= MAX_OBSERVATION_CHARS) low = mid;
    else high = mid - 1;
  }
  const chunk = envelope(offset + low);
  if (low === 0 && offset < text.length) {
    throw new Error('资源包含无法放入单条工具观察的字符');
  }
  return chunk;
}

function readChunk(
  serialized: string,
  args: Record<string, unknown>,
): string {
  const offset = optionalInteger(args, 'offset', 0);
  const limit = optionalInteger(args, 'limit', DEFAULT_CHUNK_LIMIT);
  return JSON.stringify(createResourceChunk(serialized, offset, limit));
}

function publicPlugin(artifact: PluginArtifact): Record<string, unknown> {
  return {
    id: artifact.id,
    name: artifact.name,
    pointId: artifact.pointId,
    version: artifact.version,
    enabled: artifact.enabled,
    origin: artifact.origin,
    intent: artifact.intent,
    code: artifact.code,
    spec: artifact.spec,
    ...(artifact.scope ? { scope: artifact.scope } : {}),
    ...(artifact.slug !== undefined ? { slug: artifact.slug } : {}),
    ...(artifact.category !== undefined ? { category: artifact.category } : {}),
    ...(artifact.operatorContract !== undefined ? { operatorContract: artifact.operatorContract } : {}),
    createdAt: artifact.createdAt,
    updatedAt: artifact.updatedAt,
  };
}

export function createLocalResourceReadToolKit(deps: LocalResourceReadDeps): ToolKit {
  const tools: ModelToolDefinition[] = [];
  const executors: ToolKit['executors'] = {};

  if (deps.plugins) {
    tools.push(
      chunkTool('tool.local_plugin_list', []),
      chunkTool('tool.local_plugin_read', ['id', 'offset', 'limit']),
    );
    executors['local_plugin_list'] = async (): Promise<ToolOutcome> => {
      try {
        const items = (await deps.plugins!.list()).filter((item) => item.catalogRef === undefined);
        const summary = items.map(({ id, name, pointId, version, enabled, intent }) => ({
          id, name, pointId, version, enabled, intent,
        }));
        return result(JSON.stringify({ count: summary.length, plugins: summary }), `列出 ${summary.length} 个本地自建插件`);
      } catch (error) { return failure(error, '列出本地自建插件失败'); }
    };
    executors['local_plugin_read'] = async (argsJson): Promise<ToolOutcome> => {
      try {
        const args = parseArgs(argsJson);
        const id = requiredString(args, 'id');
        const artifact = await deps.plugins!.get(id);
        if (!artifact || artifact.catalogRef !== undefined) throw new Error('本地自建插件不存在');
        const serialized = JSON.stringify(publicPlugin(artifact));
        return result(readChunk(serialized, args), `读取本地自建插件 ${id}（分块）`);
      } catch (error) { return failure(error, '读取本地自建插件失败'); }
    };
  }

  if (deps.skills) {
    tools.push(
      chunkTool('tool.local_skill_list', []),
      chunkTool('tool.local_skill_read', ['id', 'offset', 'limit']),
    );
    executors['local_skill_list'] = async (): Promise<ToolOutcome> => {
      try {
        const items = (await deps.skills!.list()).filter((entry) => entry.source === 'custom');
        const skills = items.map(({ recipe, enabled }) => ({
          id: recipe.id, name: recipe.name, version: recipe.version,
          enabled, summary: recipe.summary, category: recipe.category,
        }));
        return result(JSON.stringify({ count: skills.length, skills }), `列出 ${skills.length} 条本地自建技能`);
      } catch (error) { return failure(error, '列出本地自建技能失败'); }
    };
    executors['local_skill_read'] = async (argsJson): Promise<ToolOutcome> => {
      try {
        const args = parseArgs(argsJson);
        const id = requiredString(args, 'id');
        const entry = (await deps.skills!.list()).find((item) =>
          item.source === 'custom' && item.recipe.id === id);
        if (!entry) throw new Error('本地自建技能不存在');
        const serialized = JSON.stringify({
          enabled: entry.enabled, updatedAt: entry.updatedAt, recipe: entry.recipe,
        });
        return result(readChunk(serialized, args), `读取本地自建技能 ${id}（分块）`);
      } catch (error) { return failure(error, '读取本地自建技能失败'); }
    };
  }

  tools.push(
    chunkTool('tool.local_miniapp_list', []),
    chunkTool('tool.local_miniapp_list_files', ['id', 'offset', 'limit']),
    chunkTool('tool.local_miniapp_read_file', ['id', 'path', 'offset', 'limit']),
  );
  const getCustomMiniApp = async (id: string) => {
    const bundle = await deps.miniApps.get(id);
    if (!bundle || bundle.catalogRef !== undefined) throw new Error('本地自建小程序不存在');
    return bundle;
  };
  executors['local_miniapp_list'] = async (): Promise<ToolOutcome> => {
    try {
      const manifests = await deps.miniApps.list();
      const bundles = await Promise.all(manifests.map((manifest) => deps.miniApps.get(manifest.id)));
      const apps = bundles.flatMap((bundle) => bundle && bundle.catalogRef === undefined ? [{
        id: bundle.manifest.id, name: bundle.manifest.name, description: bundle.manifest.description,
        version: bundle.manifest.version, entry: bundle.manifest.entry,
        fileCount: Object.keys(bundle.files).length,
      }] : []);
      return result(JSON.stringify({ count: apps.length, miniApps: apps }), `列出 ${apps.length} 个本地自建小程序`);
    } catch (error) { return failure(error, '列出本地自建小程序失败'); }
  };
  executors['local_miniapp_list_files'] = async (argsJson): Promise<ToolOutcome> => {
    try {
      const id = requiredString(parseArgs(argsJson), 'id');
      const bundle = await getCustomMiniApp(id);
      // 文件枚举复用开发角色的 MiniAppStore.listFiles；长度来自同一 bundle 快照。
      const paths = (await deps.miniApps.listFiles(id)).sort((a, b) => a.localeCompare(b));
      const files = paths.map((path) => ({ path, totalLength: bundle.files[path]?.length ?? 0 }));
      return result(readChunk(JSON.stringify(files), parseArgs(argsJson)), `列出本地自建小程序文件 ${id}（分块）`);
    } catch (error) { return failure(error, '列出本地自建小程序文件失败'); }
  };
  executors['local_miniapp_read_file'] = async (argsJson): Promise<ToolOutcome> => {
    try {
      const args = parseArgs(argsJson);
      const id = requiredString(args, 'id');
      const path = requiredString(args, 'path');
      // 先验证来源，再通过开发角色共用的 MiniAppStore 读取服务读取文件。
      await getCustomMiniApp(id);
      const content = await deps.miniApps.readFile(id, path);
      return result(readChunk(content, args), `读取本地自建小程序文件 ${id}/${path}（分块）`);
    } catch (error) { return failure(error, '读取本地自建小程序文件失败'); }
  };

  return {
    tools,
    executors,
    systemPrompt: async () => getPromptText('local.resources.system'),
  };
}
