import type { KvService } from '../skill/kv/KvService';
import { validateMiniAppHtml, validateMiniAppManifest } from './MiniAppManifest';
import type { MiniAppBundle, MiniAppCatalogRef, MiniAppManifest } from './MiniAppTypes';

const APP_DOMAIN = 'mini_apps';
const APP_DATA_DOMAIN = 'mini_app_data';
const KEY_RE = /^[A-Za-z0-9_.-]{1,78}$/;
const MAX_APP_DATA_CHARS = 100_000;

function appKey(id: string): string {
  return id;
}

function dataKey(id: string, key: string): string {
  if (!KEY_RE.test(key)) throw new Error('小程序存储 key 不合法');
  return `${id}.${key}`;
}

/** 小程序工件与运行数据均由现有 KvService / IndexedDB 驱动持久化。 */
export class MiniAppStore {
  constructor(private readonly kv: KvService) {}

  async save(manifestInput: unknown, htmlInput: unknown, catalogRef?: MiniAppCatalogRef): Promise<MiniAppBundle> {
    const manifest = validateMiniAppManifest(manifestInput);
    const html = validateMiniAppHtml(htmlInput);
    const previous = await this.get(manifest.id);
    const now = Date.now();
    const bundle: MiniAppBundle = {
      manifest,
      html,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
      ...(catalogRef ? { catalogRef } : previous?.catalogRef ? { catalogRef: previous.catalogRef } : {}),
    };
    const result = await this.kv.put(APP_DOMAIN, appKey(manifest.id), bundle);
    if (!result.ok) throw new Error(result.reason ?? '保存小程序失败');
    return bundle;
  }

  async get(id: string): Promise<MiniAppBundle | null> {
    if (!/^[a-z][a-z0-9-]{1,47}$/.test(id)) return null;
    const value = await this.kv.readRaw(APP_DOMAIN, appKey(id));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const bundle = value as Partial<MiniAppBundle>;
    try {
      return {
        manifest: validateMiniAppManifest(bundle.manifest),
        html: validateMiniAppHtml(bundle.html),
        createdAt: Number(bundle.createdAt) || 0,
        updatedAt: Number(bundle.updatedAt) || 0,
        ...(bundle.catalogRef
          && typeof bundle.catalogRef.registryUrl === 'string'
          && typeof bundle.catalogRef.resourceId === 'string'
          ? { catalogRef: { ...bundle.catalogRef } }
          : {}),
      };
    } catch {
      return null;
    }
  }

  async list(): Promise<MiniAppManifest[]> {
    const entries = await this.kv.listMeta(APP_DOMAIN);
    const bundles = await Promise.all(entries.map((entry) => this.get(entry.key)));
    return bundles.flatMap((bundle) => bundle ? [bundle.manifest] : []);
  }

  async delete(id: string): Promise<void> {
    if (!/^[a-z][a-z0-9-]{1,47}$/.test(id)) throw new Error('小程序 id 不合法');
    // 主体删除是卸载的完成条件；运行数据清理放到后台，不能阻塞管理界面。
    await this.kv.remove(APP_DOMAIN, appKey(id));
    void this.cleanupData(id).catch((error: unknown) => {
      console.warn(`清理小程序运行数据失败（${id}）：`, error);
    });
  }

  private async cleanupData(id: string): Promise<void> {
    const entries = await this.kv.listMeta(APP_DATA_DOMAIN);
    const prefix = `${id}.`;
    const keys = entries.filter((entry) => entry.key.startsWith(prefix)).map((entry) => entry.key);
    for (const key of keys) await this.kv.remove(APP_DATA_DOMAIN, key);
  }

  async getData(id: string, key: string): Promise<unknown | null> {
    const bundle = await this.get(id);
    if (!bundle) throw new Error('小程序不存在');
    return this.kv.readRaw(APP_DATA_DOMAIN, dataKey(id, key));
  }

  async setData(id: string, key: string, value: unknown): Promise<void> {
    const bundle = await this.get(id);
    if (!bundle) throw new Error('小程序不存在');
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(value);
    } catch {
      throw new Error('小程序数据必须是可 JSON 序列化的值');
    }
    if (serialized === undefined || serialized.length > MAX_APP_DATA_CHARS) {
      throw new Error(`小程序单条数据不能超过 ${MAX_APP_DATA_CHARS} 个字符`);
    }
    const result = await this.kv.put(APP_DATA_DOMAIN, dataKey(id, key), value);
    if (!result.ok) throw new Error(result.reason ?? '保存小程序数据失败');
  }
}
