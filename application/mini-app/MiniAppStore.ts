import type { KvService } from '../skill/kv/KvService';
import { validateMiniAppFiles, validateMiniAppManifest, validateMiniAppFilePath } from './MiniAppManifest';
import type { MiniAppBundle, MiniAppCatalogRef, MiniAppDiagnosticEntry, MiniAppManifest } from './MiniAppTypes';
import { appendMiniAppDiagnostics, MINI_APP_DEBUG_TTL_MS } from './MiniAppDiagnostics';

const APP_DOMAIN = 'mini_apps';
const APP_DATA_DOMAIN = 'mini_app_data';
const KEY_RE = /^[A-Za-z0-9_.-]{1,78}$/;
const DEBUG_SESSION_PREFIX = '__mini_app_debug_session.';

function debugSessionKey(id: string): string {
  return `${DEBUG_SESSION_PREFIX}${id}`;
}

export interface MiniAppDebugSession {
  id: string;
  sourceId: string;
  createdAt: number;
  expiresAt: number;
  logs: MiniAppDiagnosticEntry[];
}

function appKey(id: string): string {
  return id;
}

let lastAssignedTimestamp = 0;

function nextTimestamp(previous: number | undefined): number {
  lastAssignedTimestamp = Math.max(Date.now(), lastAssignedTimestamp + 1, (previous ?? 0) + 1);
  return lastAssignedTimestamp;
}

function dataKey(id: string, key: string): string {
  if (!KEY_RE.test(key)) throw new Error('小程序存储 key 不合法');
  return `${id}.${key}`;
}

/** 小程序工件与运行数据均由现有 KvService / IndexedDB 驱动持久化。 */
export class MiniAppStore {
  constructor(private readonly kv: KvService) {}

  /** string 输入兼容旧版单 HTML；对象输入保存完整多文件工程。 */
  async save(
    manifestInput: unknown,
    sourceInput: unknown,
    catalogRef?: MiniAppCatalogRef,
  ): Promise<MiniAppBundle> {
    const manifest = validateMiniAppManifest(manifestInput);
    const previous = await this.get(manifest.id);
    const filesInput = typeof sourceInput === 'string'
      ? { ...(previous?.files ?? {}), 'index.html': sourceInput }
      : sourceInput;
    const files = validateMiniAppFiles(filesInput);
    const now = nextTimestamp(previous?.updatedAt);
    const stored = {
      manifest,
      files,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
      ...(previous?.lastUsedAt ? { lastUsedAt: previous.lastUsedAt } : {}),
      ...(catalogRef ? { catalogRef } : previous?.catalogRef ? { catalogRef: previous.catalogRef } : {}),
    };
    const result = await this.kv.put(APP_DOMAIN, appKey(manifest.id), stored);
    if (!result.ok) throw new Error(result.reason ?? '保存小程序失败');
    return { ...stored, html: files['index.html']! };
  }

  async get(id: string): Promise<MiniAppBundle | null> {
    if (!/^[a-z][a-z0-9-]{1,47}$/.test(id)) return null;
    const value = await this.kv.readRaw(APP_DOMAIN, appKey(id));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const bundle = value as Partial<MiniAppBundle> & { html?: unknown; files?: unknown };
    try {
      // 旧版持久化记录只有 html；读取时无损映射成 index.html。
      const source = bundle.files ?? (typeof bundle.html === 'string' ? { 'index.html': bundle.html } : null);
      const files = validateMiniAppFiles(source);
      return {
        manifest: validateMiniAppManifest(bundle.manifest),
        html: files['index.html']!,
        files,
        createdAt: Number(bundle.createdAt) || 0,
        updatedAt: Number(bundle.updatedAt) || 0,
        ...(Number.isFinite(bundle.lastUsedAt) ? { lastUsedAt: Number(bundle.lastUsedAt) } : {}),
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
    const bundles = await Promise.all(entries.map(async (entry) => {
      if (await this.getDebugSession(entry.key)) return null;
      return this.get(entry.key);
    }));
    return bundles
      .flatMap((bundle) => bundle ? [bundle] : [])
      .sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0) || b.createdAt - a.createdAt)
      .map((bundle) => bundle.manifest);
  }

  /** 记录宿主启动时间；不修改内容更新时间，避免运行行为污染资源版本信息。 */
  async markUsed(id: string): Promise<void> {
    const bundle = await this.get(id);
    if (!bundle) throw new Error('小程序不存在');
    const lastUsedAt = nextTimestamp(bundle.lastUsedAt);
    const result = await this.kv.put(APP_DOMAIN, appKey(id), {
      manifest: bundle.manifest,
      files: bundle.files,
      createdAt: bundle.createdAt,
      updatedAt: bundle.updatedAt,
      lastUsedAt,
      ...(bundle.catalogRef ? { catalogRef: bundle.catalogRef } : {}),
    });
    if (!result.ok) throw new Error(result.reason ?? '记录小程序使用时间失败');
  }

  /** 创建独立临时副本用于调试，不改动正式小程序及其运行数据。 */
  async createDebugSession(sourceId: string): Promise<MiniAppDebugSession> {
    const source = await this.get(sourceId);
    if (!source) throw new Error('小程序不存在，无法启动调试');
    const id = `debug-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
    const now = Date.now();
    const manifest: MiniAppManifest = { ...source.manifest, id, name: `${source.manifest.name.slice(0, 34)}（调试）` };
    await this.save(manifest, source.files);
    const session: MiniAppDebugSession = { id, sourceId, createdAt: now, expiresAt: now + MINI_APP_DEBUG_TTL_MS, logs: [] };
    const result = await this.kv.put(APP_DATA_DOMAIN, debugSessionKey(id), session);
    if (!result.ok) { await this.delete(id); throw new Error(result.reason ?? '创建临时调试会话失败'); }
    return session;
  }

  async getDebugSession(id: string): Promise<MiniAppDebugSession | null> {
    if (!id.startsWith('debug-')) return null;
    const value = await this.kv.readRaw(APP_DATA_DOMAIN, debugSessionKey(id));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const session = value as MiniAppDebugSession;
    if (session.id !== id || !Number.isFinite(session.expiresAt) || !Array.isArray(session.logs)) return null;
    if (session.expiresAt <= Date.now()) { await this.delete(id); return null; }
    return session;
  }

  async appendDebugDiagnostics(id: string, entry: MiniAppDiagnosticEntry): Promise<void> {
    const session = await this.getDebugSession(id);
    if (!session) return;
    session.logs = appendMiniAppDiagnostics(session.logs, entry);
    const result = await this.kv.put(APP_DATA_DOMAIN, debugSessionKey(id), session);
    if (!result.ok) throw new Error(result.reason ?? '保存小程序调试日志失败');
  }

  async readDebugDiagnostics(id: string): Promise<MiniAppDebugSession | null> {
    return this.getDebugSession(id);
  }

  async listFiles(id: string): Promise<string[]> {
    const bundle = await this.get(id);
    if (!bundle) throw new Error('小程序不存在');
    return Object.keys(bundle.files).sort();
  }

  async readFile(id: string, pathInput: unknown): Promise<string> {
    const bundle = await this.get(id);
    if (!bundle) throw new Error('小程序不存在');
    const path = validateMiniAppFilePath(pathInput);
    const content = bundle.files[path];
    if (content === undefined) throw new Error('小程序文件不存在：' + path);
    return content;
  }

  async writeFile(id: string, pathInput: unknown, contentInput: unknown): Promise<MiniAppBundle> {
    const bundle = await this.get(id);
    if (!bundle) throw new Error('小程序不存在；请先调用 miniapp_save 创建小程序入口');
    const path = validateMiniAppFilePath(pathInput);
    if (typeof contentInput !== 'string') throw new Error('小程序文件内容必须是文本');
    const files = validateMiniAppFiles({ ...bundle.files, [path]: contentInput });
    const updated = {
      manifest: bundle.manifest,
      files,
      createdAt: bundle.createdAt,
      updatedAt: Date.now(),
      ...(bundle.lastUsedAt ? { lastUsedAt: bundle.lastUsedAt } : {}),
      ...(bundle.catalogRef ? { catalogRef: bundle.catalogRef } : {}),
    };
    const result = await this.kv.put(APP_DOMAIN, appKey(id), updated);
    if (!result.ok) throw new Error(result.reason ?? '写入小程序文件失败');
    return { ...updated, html: files['index.html']! };
  }

  async deleteFile(id: string, pathInput: unknown): Promise<void> {
    const bundle = await this.get(id);
    if (!bundle) throw new Error('小程序不存在');
    const path = validateMiniAppFilePath(pathInput);
    if (path === 'index.html') throw new Error('不能删除小程序入口文件 index.html');
    if (bundle.files[path] === undefined) throw new Error('小程序文件不存在：' + path);
    const files = { ...bundle.files };
    delete files[path];
    const updated = {
      manifest: bundle.manifest,
      files,
      createdAt: bundle.createdAt,
      updatedAt: Date.now(),
      ...(bundle.lastUsedAt ? { lastUsedAt: bundle.lastUsedAt } : {}),
      ...(bundle.catalogRef ? { catalogRef: bundle.catalogRef } : {}),
    };
    const result = await this.kv.put(APP_DOMAIN, appKey(id), updated);
    if (!result.ok) throw new Error(result.reason ?? '删除小程序文件失败');
  }

  async delete(id: string): Promise<void> {
    if (!/^[a-z][a-z0-9-]{1,47}$/.test(id)) throw new Error('小程序 id 不合法');
    // 主体删除是卸载的完成条件；运行数据清理放到后台，不能阻塞管理界面。
    await this.kv.remove(APP_DOMAIN, appKey(id));
    await this.kv.remove(APP_DATA_DOMAIN, debugSessionKey(id));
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

  /** 导出指定小程序的全部持久化运行数据，不包含调试会话和其它小程序数据。 */
  async exportData(id: string): Promise<Array<{ key: string; value: unknown }>> {
    if (!await this.get(id)) throw new Error('小程序不存在');
    const prefix = `${id}.`;
    const entries = (await this.kv.listMeta(APP_DATA_DOMAIN))
      .filter((entry) => entry.key.startsWith(prefix))
      .map((entry) => entry.key.slice(prefix.length));
    return Promise.all(entries.map(async (key) => ({
      key,
      value: await this.kv.readRaw(APP_DATA_DOMAIN, dataKey(id, key)),
    })));
  }

  /** 用备份中的数据替换该小程序全部运行数据；先完整校验，再开始写入。 */
  async restoreData(id: string, entries: readonly { key: string; value: unknown }[]): Promise<void> {
    if (!await this.get(id)) throw new Error('小程序不存在');
    const seen = new Set<string>();
    for (const entry of entries) {
      dataKey(id, entry.key);
      if (seen.has(entry.key)) throw new Error('备份包含重复的运行数据键');
      seen.add(entry.key);
      let serialized: string | undefined;
      try { serialized = JSON.stringify(entry.value); } catch { /* checked below */ }
      if (serialized === undefined || serialized.length > 100_000) {
        throw new Error(`运行数据 ${entry.key} 不合法或超过 100000 个字符`);
      }
    }
    const prefix = `${id}.`;
    const existingKeys = (await this.kv.listMeta(APP_DATA_DOMAIN))
      .filter((entry) => entry.key.startsWith(prefix))
      .map((entry) => entry.key.slice(prefix.length));
    for (const entry of entries) {
      const result = await this.kv.put(APP_DATA_DOMAIN, dataKey(id, entry.key), entry.value);
      if (!result.ok) throw new Error(result.reason ?? `恢复运行数据失败：${entry.key}`);
    }
    // 新数据全部写入成功后才清理旧键；写入失败时不会先清空用户原有记录。
    for (const key of existingKeys) {
      if (!seen.has(key)) await this.kv.remove(APP_DATA_DOMAIN, dataKey(id, key));
    }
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
    if (serialized === undefined || serialized.length > 100_000) {
      throw new Error('小程序单条数据不能超过 100000 个字符');
    }
    const result = await this.kv.put(APP_DATA_DOMAIN, dataKey(id, key), value);
    if (!result.ok) throw new Error(result.reason ?? '保存小程序数据失败');
  }
}
