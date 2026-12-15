/**
 * weiqi-assets 资源清单客户端（纯逻辑，浏览器 API 通过依赖注入）
 * @module services/plugin-catalog/PluginCatalogClient
 *
 * 共享读取 registry.json 与同源资源路径；插件取 manifest / 源码，提示词取 JSON 包，小程序取 manifest / 多文件工程。
 * 不做安装、不碰工件存储、不碰 DOM。所有相对路径用 new URL(rel, base) 解析，
 * 并断言与清单同源：阻止 `..` 越界与 `https://evil.com/...` 外链。
 *
 * 失败语义：单个条目失败不影响其它条目；整个源失败交由调用方合并 failures。
 * 不引入超时/重试/阈值等经验常数——网络层由浏览器 fetch 自身决定，
 * 这里只把「拿不到」如实上报（守「数值有出处」约定）。
 */

import { validateRegistryUrl } from './PluginCatalogUrl';
import type { RegistryResource, PluginManifest } from './PluginCatalogTypes';

export interface PluginCatalogClientDeps {
  /** 可注入的 fetch（测试用）；默认 globalThis.fetch */
  fetchImpl?: typeof fetch;
}

/** 一条清单里能安全解析出的资源条目（附带已验证的 manifest 绝对 URL） */
/** 远端 JSON / manifest 结构违反资源契约，与网络不可达明确区分。 */
export class PluginCatalogContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PluginCatalogContractError';
  }
}

function parseCatalogJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new PluginCatalogContractError(`${label} 不是合法 JSON`);
  }
}

export interface ParsedRegistryResource {
  resource: RegistryResource;
  manifestUrl: string;
  baseUrl: string;
}

export interface ParsedRegistry {
  registryUrl: string;
  baseUrl: string;
  resources: ParsedRegistryResource[];
}

export class PluginCatalogClient {
  private readonly fetchImpl: typeof fetch;

  constructor(deps: PluginCatalogClientDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  /**
   * 取并校验顶层清单。
   * - URL 先过 validateRegistryUrl（https + 拒绝环回/私网字面地址）
   * - schemaVersion 不是 1 直接拒（宿主只认这一版格式）
   * - baseUrl 缺省时用「清单 URL 所在目录」兜底，避免自定义源漏配这一项
   * - noStore=true（手动刷新）时给底层 fetch 加 cache:'no-store'，绕过浏览器/CDN 的
   *   HTTP 缓存；正常打开面板仍走默认缓存语义。三个请求共用同一开关。
   */
  async fetchRegistry(registryUrl: string, noStore = false): Promise<ParsedRegistry> {
    const safeUrl = validateRegistryUrl(registryUrl);
    const text = await this.getText(safeUrl, noStore);
    const parsed: unknown = parseCatalogJson(text, 'registry.json');
    if (!isRecord(parsed)) throw new PluginCatalogContractError('registry.json 不是对象');
    if (parsed['schemaVersion'] !== 1) {
      throw new PluginCatalogContractError(`不认识的 schemaVersion：${String(parsed['schemaVersion'])}（宿主只支持 1）`);
    }
    const rawResources = parsed['resources'];
    if (!Array.isArray(rawResources)) throw new PluginCatalogContractError('registry.json.resources 必须是数组');

    const base = resolveBaseUrl(safeUrl, parsed['baseUrl']);
    const resources: ParsedRegistryResource[] = [];
    for (const raw of rawResources) {
      const resource = toRegistryResource(raw);
      const rel = typeof resource.path === 'string' ? resource.path : '';
      // 路径非法只跳过该条，不让整份清单失效
      if (!rel) continue;
      try {
        const manifestUrl = resolveSameOrigin(rel, base, safeUrl);
        resources.push({ resource, manifestUrl, baseUrl: base });
      } catch {
        // 越界/外链条目直接忽略（等价于「该条不可用」）
      }
    }
    return { registryUrl: safeUrl, baseUrl: base, resources };
  }

  /** 取 plugin.json：形状校验 + 与 registry 条目的 id / pointId / specVersion 对齐 */
  async fetchManifest(
    item: ParsedRegistryResource,
    noStore = false,
  ): Promise<{ manifest: PluginManifest; codeUrl: string }> {
    const text = await this.getText(item.manifestUrl, noStore);
    const parsed: unknown = parseCatalogJson(text, 'plugin.json');
    if (!isRecord(parsed)) throw new PluginCatalogContractError('plugin.json 不是对象');

    const manifest: PluginManifest = {
      id: requireString(parsed, 'id'),
      name: requireString(parsed, 'name'),
      type: requireString(parsed, 'type'),
      pointId: requireString(parsed, 'pointId'),
      specVersion: requireInteger(parsed, 'specVersion'),
      entry: requireString(parsed, 'entry'),
      code: requireString(parsed, 'code'),
      origin: parsed['origin'] === 'llm' ? 'llm' : 'manual',
      intent: requireString(parsed, 'intent'),
    };
    // workflow-operator 的算子契约必须完整。旧 exposes[].params 格式不再读取：
    // 这次契约升级是单版本边界，旧资源需在资源仓库按新字段重新发布，不能静默降级成空 Schema。
    const exposures = parsed['exposes'];
    if (exposures !== undefined) {
      if (!Array.isArray(exposures)) throw new PluginCatalogContractError('plugin.json.exposes 必须是数组');
      manifest.exposes = exposures.map((raw, index) => {
        if (!isRecord(raw)) throw new PluginCatalogContractError(`exposes[${index}] 必须是对象`);
        const inputSchema = raw['inputSchema'];
        const outputSchema = raw['outputSchema'];
        const kind = raw['kind'];
        const idempotent = raw['idempotent'];
        if (!isRecord(inputSchema) || !isRecord(outputSchema)
          || (kind !== 'pure' && kind !== 'io' && kind !== 'effect')
          || typeof idempotent !== 'boolean') {
          const legacy = Object.prototype.hasOwnProperty.call(raw, 'params');
          throw new PluginCatalogContractError(legacy
            ? '旧 exposes[].params 契约已停止支持；请重新发布并声明 inputSchema、outputSchema、kind、idempotent'
            : `exposes[${index}] 缺少 inputSchema、outputSchema、kind 或 idempotent`);
        }
        return {
          name: typeof raw['name'] === 'string' ? raw['name'] : '',
          description: typeof raw['description'] === 'string' ? raw['description'] : '',
          inputSchema,
          outputSchema,
          kind,
          idempotent,
        };
      });
    }
    const smoke = parsed['smoke'];
    if (Array.isArray(smoke)) {
      manifest.smoke = smoke.filter(isRecord).map((s) => {
        const c: { method?: string; args: unknown[]; expect: unknown } = {
          args: Array.isArray(s['args']) ? s['args'] : [],
          expect: s['expect'],
        };
        if (typeof s['method'] === 'string') c.method = s['method'];
        return c;
      });
    }
    if (typeof parsed['category'] === 'string') manifest.category = parsed['category'];
    if (manifest.type !== 'plugin') throw new PluginCatalogContractError('type 不是 plugin');
    if (item.resource.id !== undefined && manifest.id !== item.resource.id) {
      throw new PluginCatalogContractError('manifest.id 与 registry 条目不一致');
    }
    if (item.resource.pointId !== undefined && manifest.pointId !== item.resource.pointId) {
      throw new PluginCatalogContractError('manifest.pointId 与 registry 条目不一致');
    }
    if (item.resource.specVersion !== undefined && manifest.specVersion !== item.resource.specVersion) {
      throw new PluginCatalogContractError('manifest.specVersion 与 registry 条目不一致');
    }

    const codeUrl = resolveSameOrigin(manifest.code, item.baseUrl, item.manifestUrl);
    return { manifest, codeUrl };
  }

  /** 读取 weiqi-assets 的纯 JSON 提示词包；正文只覆盖宿主预先登记的 Prompt ID。 */
  async fetchPromptBundle(
    item: ParsedRegistryResource,
    noStore = false,
  ): Promise<{ id: string; name: string; version: number; prompts: Array<{ id: string; name: string; content: string }> }> {
    if (item.resource.type !== 'prompt') {
      throw new PluginCatalogContractError('资源类型不是 prompt');
    }
    const text = await this.getText(item.manifestUrl, noStore);
    const parsed: unknown = parseCatalogJson(text, 'prompt.json');
    if (!isRecord(parsed)) throw new PluginCatalogContractError('prompt.json 不是对象');
    if (parsed['type'] !== 'prompt') throw new PluginCatalogContractError('prompt.json.type 必须是 prompt');
    const id = requireString(parsed, 'id');
    if (item.resource.id !== undefined && id !== item.resource.id) {
      throw new PluginCatalogContractError('prompt.json.id 与 registry 条目不一致');
    }
    const name = requireString(parsed, 'name');
    const version = requireInteger(parsed, 'version');
    const rawPrompts = parsed['prompts'];
    if (!Array.isArray(rawPrompts) || rawPrompts.length === 0) {
      throw new PluginCatalogContractError('prompt.json.prompts 必须是非空数组');
    }
    const seen = new Set<string>();
    const prompts = rawPrompts.map((raw, index) => {
      if (!isRecord(raw)) throw new PluginCatalogContractError(`prompts[${index}] 必须是对象`);
      const promptId = requireString(raw, 'id');
      const promptName = requireString(raw, 'name');
      const content = requireString(raw, 'content');
      if (!/^[a-z0-9][a-z0-9._-]*$/.test(promptId)) {
        throw new PluginCatalogContractError(`prompts[${index}].id 格式不合法`);
      }
      if (seen.has(promptId)) throw new PluginCatalogContractError(`Prompt ID 重复：${promptId}`);
      seen.add(promptId);
      return { id: promptId, name: promptName, content };
    });
    return { id, name, version, prompts };
  }

  /** 只读取在线小程序 manifest 元数据；列表浏览不下载任何工程文件。 */
  async fetchMiniAppManifest(
    item: ParsedRegistryResource,
    noStore = false,
  ): Promise<{ manifest: Record<string, unknown>; files: string[] }> {
    if (item.resource.type !== 'miniapp') {
      throw new PluginCatalogContractError('资源类型不是 miniapp');
    }
    const text = await this.getText(item.manifestUrl, noStore);
    const parsed: unknown = parseCatalogJson(text, 'miniapp.json');
    if (!isRecord(parsed)) throw new PluginCatalogContractError('miniapp.json 不是对象');
    if (parsed['type'] !== 'miniapp') throw new PluginCatalogContractError('miniapp.json.type 必须是 miniapp');
    const id = requireString(parsed, 'id');
    if (item.resource.id !== undefined && id !== item.resource.id) {
      throw new PluginCatalogContractError('miniapp.json.id 与 registry 条目不一致');
    }
    const entry = requireString(parsed, 'entry');
    if (entry !== 'index.html') {
      throw new PluginCatalogContractError('V1 小程序入口必须是 index.html');
    }
    const declared = parsed['files'] === undefined ? [entry] : parsed['files'];
    if (!Array.isArray(declared) || declared.length === 0 || !declared.every((path) => typeof path === 'string' && path.trim())) {
      throw new PluginCatalogContractError('miniapp.json.files 必须是非空相对路径数组');
    }
    const paths = declared as string[];
    if (!paths.includes(entry)) throw new PluginCatalogContractError('miniapp.json.files 必须包含 index.html');
    if (new Set(paths).size !== paths.length) throw new PluginCatalogContractError('miniapp.json.files 不能包含重复路径');
    for (const path of paths) {
      if (path.startsWith('/') || path.includes('\\\\') || /[:?#]/.test(path)
        || path.split('/').some((part) => !part || part === '.' || part === '..')
        || !/^[A-Za-z0-9._/-]+$/.test(path)) {
        throw new PluginCatalogContractError('miniapp.json.files 包含不合法的工程相对路径：' + path);
      }
      resolveSameOrigin(path, new URL('.', item.manifestUrl).toString(), item.manifestUrl);
    }
    return { manifest: parsed, files: paths };
  }

  /** 仅在用户安装/更新时下载完整工程；列表浏览不得调用此方法。 */
  async fetchMiniAppBundle(
    item: ParsedRegistryResource,
    noStore = false,
  ): Promise<{ manifest: Record<string, unknown>; html: string; files: Record<string, string> }> {
    const { manifest, files: paths } = await this.fetchMiniAppManifest(item, noStore);
    const base = new URL('.', item.manifestUrl).toString();
    const files: Record<string, string> = {};
    let totalChars = 0;
    for (const path of paths) {
      const fileUrl = resolveSameOrigin(path, base, item.manifestUrl);
      const content = await this.getText(fileUrl, noStore);
      totalChars += content.length;
      if (content.length > 1_000_000 || totalChars > 1_000_000) {
        throw new PluginCatalogContractError('小程序工程源码总量超过 1 MB');
      }
      files[path] = content;
    }
    return { manifest, html: files['index.html']!, files };
  }

  /** 取源码正文；不执行、不求值，只作为字符串交给宿主校验 */
  async fetchCode(codeUrl: string, noStore = false): Promise<string> {
    return this.getText(codeUrl, noStore);
  }

  private async getText(url: string, noStore: boolean): Promise<string> {
    const res = noStore
      ? await this.fetchImpl(url, { cache: 'no-store' })
      : await this.fetchImpl(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
    return res.text();
  }
}

// ---------- 内部纯函数（导出供单测直接断言） ----------

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function requireString(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  if (typeof v !== 'string' || !v.trim()) throw new PluginCatalogContractError(`缺少字段 ${key}`);
  return v;
}

function requireInteger(obj: Record<string, unknown>, key: string): number {
  const v = obj[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
    throw new PluginCatalogContractError(`字段 ${key} 必须是 >=1 的整数`);
  }
  return v;
}

/** 未知字段不进类型，避免把自定义源的额外元数据带进宿主逻辑 */
function toRegistryResource(raw: unknown): RegistryResource {
  if (!isRecord(raw)) return {};
  const r: RegistryResource = {};
  if (typeof raw['id'] === 'string') r.id = raw['id'];
  if (typeof raw['type'] === 'string') r.type = raw['type'];
  if (typeof raw['name'] === 'string') r.name = raw['name'];
  if (typeof raw['summary'] === 'string') r.summary = raw['summary'];
  if (typeof raw['path'] === 'string') r.path = raw['path'];
  if (typeof raw['pointId'] === 'string') r.pointId = raw['pointId'];
  if (typeof raw['specVersion'] === 'number') r.specVersion = raw['specVersion'];
  if (typeof raw['category'] === 'string') r.category = raw['category'];
  return r;
}

/**
 * 清单基准：优先 registry.baseUrl；否则用清单 URL 的目录。
 * baseUrl 必须与清单 URL 同源（GitHub Pages / 自建静态站都在同一 origin）。
 */
export function resolveBaseUrl(registryUrl: string, rawBaseUrl: unknown): string {
  const fallback = new URL('.', registryUrl).toString();
  if (typeof rawBaseUrl !== 'string' || !rawBaseUrl.trim()) return fallback;
  let candidate: URL;
  try {
    candidate = new URL(rawBaseUrl, registryUrl);
  } catch {
    return fallback;
  }
  const origin = new URL(registryUrl).origin;
  if (candidate.origin !== origin) {
    throw new PluginCatalogContractError('registry.baseUrl 与清单不同源，拒绝拼接');
  }
  // 规范化为带尾斜杠的目录 URL，new URL(rel, base) 才不会丢掉最后一段
  if (!candidate.pathname.endsWith('/')) candidate.pathname += '/';
  return candidate.toString();
}

/**
 * 把资源相对路径解析成绝对 URL，并断言与「清单来源」同源。
 * 引用 URL 允许是条目自身（manifest 的 code），用于计算同源判定的锚点。
 */
export function resolveSameOrigin(rel: string, base: string, anchorUrl: string): string {
  if (rel.startsWith('/') || rel.includes('\\')) {
    throw new PluginCatalogContractError(`路径不是仓库内相对路径：${rel}`);
  }
  // 与 weiqi-assets/scripts/validate.mjs 的 safePath 同源：路径段里出现 ..
  // 一律拒（即使 new URL 解析后仍在同一 origin，也可能跳出资源目录读到别的文件）。
  if (rel.split('/').includes('..')) {
    throw new PluginCatalogContractError(`路径含 .. 越界：${rel}`);
  }
  let resolved: URL;
  try {
    resolved = new URL(rel, base);
  } catch {
    throw new PluginCatalogContractError(`路径无法解析：${rel}`);
  }
  const allowed = new URL(anchorUrl).origin;
  if (resolved.origin !== allowed) throw new PluginCatalogContractError(`路径指向站外：${rel}`);
  // 与源 URL 同口径：https + 无环回/私网字面地址（见 PluginCatalogUrl.ts）
  return validateRegistryUrl(resolved.toString());
}
