import { validateMiniAppManifest } from '@application/mini-app/MiniAppManifest';
import type { MiniAppBundle, MiniAppCatalogRef, MiniAppManifest } from '@application/mini-app/MiniAppTypes';
import type { MiniAppStore } from '@application/mini-app/MiniAppStore';
import { PluginCatalogClient, PluginCatalogContractError } from '@services/plugin-catalog/PluginCatalogClient';
import type { ParsedRegistryResource } from '@services/plugin-catalog/PluginCatalogClient';
import type { CatalogSource } from '@services/plugin-catalog/PluginCatalogTypes';
import { PluginCatalogSources } from '@services/plugin-catalog/PluginCatalogSources';

export type MiniAppCatalogState = 'new' | 'update' | 'installed' | 'conflict' | 'incompatible' | 'unavailable';

export interface MiniAppCatalogItem {
  registryUrl: string;
  official: boolean;
  resourceId: string;
  name: string;
  summary: string;
  category?: string;
  state: MiniAppCatalogState;
  manifest?: MiniAppManifest;
  /** 内部定位信息；列表数据不携带工程源码。 */
  catalogEntry: ParsedRegistryResource;
  reason?: string;
}

export interface MiniAppCatalogBrowseResult {
  items: MiniAppCatalogItem[];
  failures: Array<{ registryUrl: string; reason: string }>;
}

export interface MiniAppCatalogInstallResult {
  ok: boolean;
  action: 'installed' | 'updated' | 'unchanged' | 'rejected';
  message: string;
  bundle?: MiniAppBundle;
}

/** 小程序在线资源编排：列表只取元数据，安装/更新时才下载完整工程。 */
export class MiniAppCatalogService {
  private readonly client: PluginCatalogClient;
  private readonly sources: PluginCatalogSources;

  constructor(
    private readonly store: MiniAppStore,
    deps: { client?: PluginCatalogClient; sources?: PluginCatalogSources } = {},
  ) {
    this.client = deps.client ?? new PluginCatalogClient();
    this.sources = deps.sources ?? new PluginCatalogSources();
  }

  async currentSource(): Promise<CatalogSource> {
    return this.sources.current();
  }

  async browse(noStore = false): Promise<MiniAppCatalogBrowseResult> {
    const items: MiniAppCatalogItem[] = [];
    const failures: MiniAppCatalogBrowseResult['failures'] = [];
    for (const source of await this.sources.list()) {
      let registry: Awaited<ReturnType<PluginCatalogClient['fetchRegistry']>>;
      try {
        registry = await this.client.fetchRegistry(source.url, noStore);
      } catch (error) {
        failures.push({ registryUrl: source.url, reason: messageOf(error) });
        continue;
      }
      const resources = registry.resources.filter((entry) => entry.resource.type === 'miniapp');
      items.push(...await Promise.all(resources.map((resource) => this.buildItem(source, resource, noStore))));
    }
    return { items, failures };
  }

  async install(item: MiniAppCatalogItem): Promise<MiniAppCatalogInstallResult> {
    if ((item.state !== 'new' && item.state !== 'update') || !item.manifest) {
      return { ok: false, action: 'rejected', message: item.reason ?? '该小程序资源当前不可安装' };
    }
    const catalogRef: MiniAppCatalogRef = { registryUrl: item.registryUrl, resourceId: item.resourceId };
    const local = await this.store.get(item.manifest.id);
    if (local && !sameCatalogRef(local.catalogRef, catalogRef)) {
      return {
        ok: false,
        action: 'rejected',
        message: `本地已有同 ID 的小程序「${local.manifest.name}」，来源不同；为避免覆盖，拒绝安装。`,
      };
    }

    // 用户明确点击安装/更新后，才下载 manifest 声明的完整工程文件。
    // 更新必须绕过 HTTP 缓存：列表显示的版本可能比浏览器缓存中的 manifest 更新。
    const remote = await this.client.fetchMiniAppBundle(item.catalogEntry, true);
    const manifest = validateMiniAppManifest(remote.manifest);
    if (manifest.id !== item.manifest.id || manifest.version !== item.manifest.version) {
      throw new Error(
        `下载的小程序版本与在线目录不一致（目录 ${item.manifest.version}，下载 ${manifest.version}），未覆盖本地版本；请刷新后重试。`,
      );
    }
    const category = item.category ?? manifest.category;
    const normalizedManifest = category ? { ...manifest, category } : manifest;
    if (local && local.manifest.version === normalizedManifest.version
      && JSON.stringify(local.manifest) === JSON.stringify(normalizedManifest)
      && JSON.stringify(local.files) === JSON.stringify(remote.files)) {
      return { ok: true, action: 'unchanged', message: '已是最新，无需更新', bundle: local };
    }
    const bundle = await this.store.save(normalizedManifest, remote.files, catalogRef);
    return {
      ok: true,
      action: local ? 'updated' : 'installed',
      message: local ? '小程序已更新' : '小程序已安装',
      bundle,
    };
  }

  private async buildItem(
    source: CatalogSource,
    item: ParsedRegistryResource,
    noStore: boolean,
  ): Promise<MiniAppCatalogItem> {
    const resource = item.resource;
    const base: MiniAppCatalogItem = {
      registryUrl: source.url,
      official: source.official,
      resourceId: resource.id ?? item.manifestUrl,
      name: resource.name ?? resource.id ?? '未命名小程序',
      summary: resource.summary ?? '',
      state: 'unavailable',
      catalogEntry: item,
      ...(resource.category !== undefined ? { category: resource.category } : {}),
    };
    try {
      // 每个条目只读取小型 manifest；不读取 index.html、CSS、JS 等工程文件。
      const remote = await this.client.fetchMiniAppManifest(item, noStore);
      const manifest = validateMiniAppManifest(remote.manifest);
      const category = resource.category ?? manifest.category;
      const normalizedManifest = category ? { ...manifest, category } : manifest;
      const local = await this.store.get(normalizedManifest.id);
      const details = {
        name: normalizedManifest.name,
        summary: normalizedManifest.description,
        ...(category ? { category } : {}),
        manifest: normalizedManifest,
      };
      if (!local) return { ...base, ...details, state: 'new' };
      const catalogRef = { registryUrl: source.url, resourceId: resource.id ?? item.manifestUrl };
      if (!sameCatalogRef(local.catalogRef, catalogRef)) {
        return { ...base, ...details, state: 'conflict', reason: '本地已有同 ID、但来源不同的小程序；不会自动覆盖。' };
      }
      // 资源仓库要求每次改动递增 SemVer；列表无需下载源码比较。
      return { ...base, ...details, state: local.manifest.version === normalizedManifest.version ? 'installed' : 'update' };
    } catch (error) {
      return {
        ...base,
        state: error instanceof PluginCatalogContractError ? 'incompatible' : 'unavailable',
        reason: messageOf(error),
      };
    }
  }
}

function sameCatalogRef(left: MiniAppCatalogRef | undefined, right: MiniAppCatalogRef): boolean {
  return left !== undefined && left.registryUrl === right.registryUrl && left.resourceId === right.resourceId;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
