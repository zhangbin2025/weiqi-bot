import type { MiniAppAudioRecord } from '../../../../../application/mini-app/MiniAppTypes';

interface StoredAudio extends MiniAppAudioRecord {
  appId: string;
  blob: Blob;
}

export interface MiniAppAudioTransferFile {
  blob: Blob;
  name: string;
  mimeType: string;
  durationMs: number;
}

const extensionByMime: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/mpeg': 'mp3',
};

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('weiqi-miniapp-audio', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('recordings')) {
        const store = db.createObjectStore('recordings', { keyPath: 'id' });
        store.createIndex('appId', 'appId', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('录音历史数据库不可用'));
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('录音数据读取失败'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('录音数据保存失败'));
    tx.onabort = () => reject(tx.error || new Error('录音数据保存已中止'));
  });
}

export interface MiniAppAudioBackupRecord extends MiniAppAudioRecord {
  blob: Blob;
}

/** Read all binary recordings owned by one mini-app for its backup. */
export async function exportMiniAppAudio(appId: string): Promise<MiniAppAudioBackupRecord[]> {
  const db = await openDatabase();
  try {
    const records = await requestResult<StoredAudio[]>(
      db.transaction('recordings').objectStore('recordings').index('appId').getAll(appId),
    );
    return records.map(({ appId: _appId, ...record }) => record);
  } finally { db.close(); }
}

/** Replace one mini-app's recordings in a single IndexedDB write transaction. */
export async function restoreMiniAppAudio(
  appId: string,
  records: readonly MiniAppAudioBackupRecord[],
): Promise<void> {
  const ids = new Set<string>();
  for (const record of records) {
    if (!record || typeof record.id !== 'string' || !record.id.startsWith(appId + ':')
      || ids.has(record.id) || !(record.blob instanceof Blob)
      || record.blob.size !== record.size || !Number.isFinite(record.createdAt)
      || !Number.isFinite(record.durationMs) || typeof record.name !== 'string'
      || typeof record.mimeType !== 'string') {
      throw new Error('备份中的录音记录无效');
    }
    ids.add(record.id);
  }
  const db = await openDatabase();
  try {
    const existing = await requestResult<StoredAudio[]>(
      db.transaction('recordings').objectStore('recordings').index('appId').getAll(appId),
    );
    const tx = db.transaction('recordings', 'readwrite');
    const store = tx.objectStore('recordings');
    for (const item of existing) store.delete(item.id);
    for (const record of records) store.put({ ...record, appId } satisfies StoredAudio);
    await transactionDone(tx);
  } finally { db.close(); }
}

/** Read an app-owned recording as a Blob without exposing binary data to the mini-app iframe. */
export async function getMiniAppAudioTransferFile(appId: string, recordId: string): Promise<MiniAppAudioTransferFile> {
  const db = await openDatabase();
  try {
    const item = await requestResult<StoredAudio | undefined>(
      db.transaction('recordings').objectStore('recordings').get(recordId),
    );
    if (!item || item.appId !== appId) throw new Error('录音不存在');
    const mimeType = item.mimeType.split(';')[0]?.trim().toLowerCase() || 'audio/webm';
    const extension = extensionByMime[mimeType] || 'audio';
    return {
      blob: item.blob,
      name: `voice-${item.createdAt}-${item.durationMs}ms.${extension}`,
      mimeType: item.mimeType,
      durationMs: item.durationMs,
    };
  } finally { db.close(); }
}

/** Persist a received voice message in the current mini-app's isolated audio library. */
export async function saveMiniAppReceivedAudio(
  appId: string,
  blob: Blob,
  name: string,
  mimeType: string,
): Promise<MiniAppAudioRecord> {
  if (!mimeType.toLowerCase().startsWith('audio/') && !blob.type.toLowerCase().startsWith('audio/')) {
    throw new Error('收到的文件不是支持的音频格式');
  }
  if (!blob.size) throw new Error('语音文件为空');
  if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
    try { await navigator.storage.persist(); } catch { /* Continue with IndexedDB even if persistence is not granted. */ }
  }
  const createdAt = Date.now();
  const record: StoredAudio = {
    id: appId + ':' + createdAt + ':' + crypto.randomUUID(),
    appId,
    name: name.trim() || '语音消息',
    mimeType: mimeType || blob.type || 'application/octet-stream',
    size: blob.size,
    durationMs: Number(name.match(/-(\d+)ms\./i)?.[1]) || 0,
    createdAt,
    blob,
  };
  const db = await openDatabase();
  try {
    const tx = db.transaction('recordings', 'readwrite');
    tx.objectStore('recordings').put(record);
    await transactionDone(tx);
  } finally { db.close(); }
  const { appId: _appId, blob: _blob, ...metadata } = record;
  return metadata;
}
