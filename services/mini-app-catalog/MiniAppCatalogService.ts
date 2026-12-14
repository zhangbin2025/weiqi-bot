import { validateMiniAppFiles, validateMiniAppManifest } from '@application/mini-app/MiniAppManifest';
import type { MiniAppBundle, MiniAppCatalogRef, MiniAppManifest } from '@application/mini-app/MiniAppTypes';
import type { MiniAppStore } from '@application/mini-app/MiniAppStore';
import { PluginCatalogClient, PluginCatalogContractError } from '@services/plugin-catalog/PluginCatalogClient';
import type { ParsedRegistryResource } from '@services/plugin-catalog/PluginCatalogClient';
import type { CatalogSource } from '@services/plugin-catalog/PluginCatalogTypes';
import { PluginCatalogSources } from '@services/plugin-catalog/PluginCatalogSources';

export type MiniAppCatalogState =
  | 'new'
  | 'update'
  | 'installed'
  | 'conflict'
  | 'incompatible'
  | 'unavailable';

export interface MiniAppCatalogItem {
  registryUrl: string;
  official: boolean;
  resourceId: string;
  name: string;
  summary: string;
  category?: string;
  state: MiniAppCatalogState;
  manifest?: MiniAppManifest;
  html?: string;
  files?: Record<string, string>;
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

/** 小程序在线资源编排：复用插件目录的源配置、registry 解析和同源路径校验。 */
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
      for (const resource of registry.resources.filter((entry) => entry.resource.type === 'miniapp')) {
        items.push(await this.buildItem(source, resource, noStore));
      }
    }
    return { items, failures };
  }

  async install(item: MiniAppCatalogItem): Promise<MiniAppCatalogInstallResult> {
    if ((item.state !== 'new' && item.state !== 'update') || !item.manifest || !item.files) {
      return { ok: false, action: 'rejected', message: item.reason ?? '该小程序资源当前不可安装' };
    }
    const catalogRef: MiniAppCatalogRef = {
      registryUrl: item.registryUrl,
      resourceId: item.resourceId,
    };
    const local = await this.store.get(item.manifest.id);
    if (local && !sameCatalogRef(local.catalogRef, catalogRef)) {
      return {
        ok: false,
        action: 'rejected',
        message: `本地已有同 ID 的小程序「${local.manifest.name}」，来源不同；为避免覆盖，拒绝安装。`,
      };
    }
    const manifest = item.category ? { ...item.manifest, category: item.category } : item.manifest;
    if (local && JSON.stringify(local.manifest) === JSON.stringify(manifest) && JSON.stringify(local.files) === JSON.stringify(item.files)) {
      return { ok: true, action: 'unchanged', message: '已是最新，无需更新', bundle: local };
    }
    const bundle = await this.store.save(manifest, item.files, catalogRef);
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
      ...(resource.category !== undefined ? { category: resource.category } : {}),
    };
    try {
      const remote = await this.client.fetchMiniAppBundle(item, noStore);
      let manifest: MiniAppManifest;
      let files: Record<string, string>;
      try {
        manifest = validateMiniAppManifest(remote.manifest);
        files = validateMiniAppFiles(remote.files);
      } catch (error) {
        return { ...base, state: 'incompatible', reason: messageOf(error) };
      }
      // validateMiniAppFiles guarantees a non-empty index.html entry; keep the
      // narrowed value rather than re-reading an unchecked Record index.
      const html = files['index.html'];
      if (html === undefined) {
        return { ...base, state: 'incompatible', reason: '小程序必须包含非空 index.html 入口文件' };
      }
      const category = resource.category ?? manifest.category;
      const normalizedManifest = category ? { ...manifest, category } : manifest;
      const local = await this.store.get(normalizedManifest.id);
      if (!local) return { ...base, name: normalizedManifest.name, summary: normalizedManifest.description, ...(category ? { category } : {}), manifest: normalizedManifest, html, files, state: 'new' };
      const catalogRef = { registryUrl: source.url, resourceId: resource.id ?? item.manifestUrl };
      if (!sameCatalogRef(local.catalogRef, catalogRef)) {
        return {
          ...base,
          name: normalizedManifest.name,
          summary: normalizedManifest.description,
          ...(category ? { category } : {}),
          manifest: normalizedManifest,
          html,
          files,
          state: 'conflict',
          reason: '本地已有同 ID、但来源不同的小程序；不会自动覆盖。',
        };
      }
      const changed = JSON.stringify(local.manifest) !== JSON.stringify(normalizedManifest) || JSON.stringify(local.files) !== JSON.stringify(files);
      return {
        ...base,
        name: normalizedManifest.name,
        summary: normalizedManifest.description,
        ...(category ? { category } : {}),
        manifest: normalizedManifest,
        html,
        files,
        state: changed ? 'update' : 'installed',
      };
    } catch (error) {
      return {
        ...base,
        state: error instanceof PluginCatalogContractError ? 'incompatible' : 'unavailable',
        reason: messageOf(error),
      };
    }
  }
}

function sameCatalogRef(
  left: MiniAppCatalogRef | undefined,
  right: MiniAppCatalogRef,
): boolean {
  return left !== undefined
    && left.registryUrl === right.registryUrl
    && left.resourceId === right.resourceId;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
