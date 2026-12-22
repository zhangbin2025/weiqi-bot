import type { MiniAppStore } from '../../../../../application/mini-app/MiniAppStore';
import type { MiniAppAudioRecord, MiniAppBundle, MiniAppCatalogRef } from '../../../../../application/mini-app/MiniAppTypes';
import {
  exportMiniAppAudio, restoreMiniAppAudio, type MiniAppAudioBackupRecord,
} from './MiniAppAudioStore';
import type { WebFileExporter } from '../../../../../infrastructure/utils/export/WebFileExporter';

const BACKUP_FORMAT = 'weiqi-mini-app-backup';
const BACKUP_VERSION = 1;

interface EncodedRecording extends MiniAppAudioRecord {
  data: string;
}

interface MiniAppBackup {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  exportedAt: number;
  app: Pick<MiniAppBundle, 'manifest' | 'files'> & { catalogRef?: MiniAppCatalogRef };
  data: Array<{ key: string; value: unknown }>;
  recordings: EncodedRecording[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function blobToBase64(blob: Blob): Promise<string> {
  return blob.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
  });
}

function base64ToBlob(value: string, mimeType: string): Blob {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}

function safeFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 80) || 'mini-app';
}

export async function exportMiniAppBackup(
  store: MiniAppStore,
  exporter: WebFileExporter,
  id: string,
): Promise<void> {
  const app = await store.get(id);
  if (!app) throw new Error('小程序不存在');
  const [data, audio] = await Promise.all([store.exportData(id), exportMiniAppAudio(id)]);
  const recordings = await Promise.all(audio.map(async ({ blob, ...record }) => ({
    ...record,
    data: await blobToBase64(blob),
  })));
  const backup: MiniAppBackup = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: Date.now(),
    app: {
      manifest: app.manifest,
      files: app.files,
      ...(app.catalogRef ? { catalogRef: app.catalogRef } : {}),
    },
    data,
    recordings,
  };
  const result = await exporter.exportJSON(
    backup,
    safeFilename(app.manifest.name) + '.backup.json',
  );
  if (!result.success) throw new Error(result.error || '导出备份失败');
}

export async function importMiniAppBackup(
  store: MiniAppStore,
  file: File,
  confirmReplace: (name: string, id: string) => boolean,
): Promise<string> {
  let parsed: unknown;
  try { parsed = JSON.parse(await file.text()) as unknown; }
  catch { throw new Error('备份文件不是有效的 JSON'); }
  if (!isRecord(parsed) || parsed['format'] !== BACKUP_FORMAT || parsed['version'] !== BACKUP_VERSION
    || !isRecord(parsed['app']) || !isRecord(parsed['app']['manifest'])
    || !isRecord(parsed['app']['files']) || !Array.isArray(parsed['data'])
    || !Array.isArray(parsed['recordings'])) {
    throw new Error('备份文件格式不受支持或内容不完整');
  }

  const manifest = parsed['app']['manifest'];
  const files = parsed['app']['files'];
  const data = parsed['data'] as Array<{ key: string; value: unknown }>;
  if (!data.every((entry) => isRecord(entry) && typeof entry['key'] === 'string' && 'value' in entry)
    || !Object.values(files).every((value) => typeof value === 'string')) {
    throw new Error('备份中的工程文件或运行数据格式无效');
  }
  const appId = manifest['id'];
  if (typeof appId !== 'string' || !/^[a-z][a-z0-9-]{1,47}$/.test(appId)) {
    throw new Error('备份中的小程序 ID 无效');
  }
  const rawCatalogRef = parsed['app']['catalogRef'];
  let catalogRef: MiniAppCatalogRef | undefined;
  if (rawCatalogRef !== undefined) {
    if (!isRecord(rawCatalogRef)
      || typeof rawCatalogRef['registryUrl'] !== 'string'
      || typeof rawCatalogRef['resourceId'] !== 'string'
      || !rawCatalogRef['resourceId'].trim()) {
      throw new Error('备份中的小程序来源信息无效');
    }
    try {
      const url = new URL(rawCatalogRef['registryUrl']);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error();
    } catch {
      throw new Error('备份中的小程序来源地址无效');
    }
    catalogRef = {
      registryUrl: rawCatalogRef['registryUrl'],
      resourceId: rawCatalogRef['resourceId'],
    };
  }
  const dataKeys = new Set<string>();
  for (const entry of data) {
    if (!/^[A-Za-z0-9_.-]{1,78}$/.test(entry.key) || dataKeys.has(entry.key)) {
      throw new Error('备份中的运行数据键无效或重复');
    }
    dataKeys.add(entry.key);
    let serialized: string | undefined;
    try { serialized = JSON.stringify(entry.value); } catch { /* checked below */ }
    if (serialized === undefined || serialized.length > 100_000) {
      throw new Error(`运行数据 ${entry.key} 不合法或超过 100000 个字符`);
    }
  }
  const recordings: MiniAppAudioBackupRecord[] = parsed['recordings'].map((raw) => {
    if (!isRecord(raw) || typeof raw['id'] !== 'string' || typeof raw['name'] !== 'string'
      || typeof raw['mimeType'] !== 'string' || typeof raw['size'] !== 'number'
      || typeof raw['durationMs'] !== 'number' || typeof raw['createdAt'] !== 'number'
      || typeof raw['data'] !== 'string') {
      throw new Error('备份中的录音记录格式无效');
    }
    const encoded = raw['data'];
    const mimeType = raw['mimeType'];
    const { data: _data, ...record } = raw;
    if (typeof record['id'] !== 'string' || !record['id'].startsWith(appId + ':')) {
      throw new Error('备份中的录音不属于该小程序');
    }
    const blob = base64ToBlob(encoded, mimeType);
    if (blob.size !== record['size']) throw new Error('备份中的录音数据长度不匹配');
    return { ...record, blob } as MiniAppAudioBackupRecord;
  });

  const existing = await store.get(appId);
  if (existing && !confirmReplace(existing.manifest.name, appId)) throw new Error('已取消恢复');

  // 所有备份内容完成格式、路径、大小和二进制校验后，才开始写入本地存储。
  const saved = await store.save(manifest, files, catalogRef);
  await store.restoreData(saved.manifest.id, data);
  await restoreMiniAppAudio(saved.manifest.id, recordings);
  return saved.manifest.id;
}
