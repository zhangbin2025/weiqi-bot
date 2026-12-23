const DB_NAME = 'weiqi-external-file-handoffs';
const STORE_NAME = 'files';
const HANDOFF_TTL_MS = 30 * 60 * 1000;

/**
 * IndexedDB 中不直接持久化 File 对象。
 * GeckoView 对从 IndexedDB 还原的 File 调用 arrayBuffer() 可能抛出
 * AbortError（the operation was aborted）；普通文件选择器得到的 File 不经过这一步。
 * 保存原始字节和元数据，消费时重新构造一个独立 File，统一后续附件读取行为。
 */
interface ExternalFileRecord {
  id: string;
  name: string;
  type: string;
  lastModified: number;
  bytes: ArrayBuffer;
  expiresAt: number;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('打开文件交接存储失败'));
  });
}

/** 将 Android 收到的文件保存为一次性引用；URL 只传短 ID，不传文件正文。 */
export async function saveExternalFileHandoff(file: File): Promise<string> {
  // 先落成普通 ArrayBuffer，避免 IndexedDB 对 GeckoView File/Blob 后端对象的序列化差异。
  const bytes = await file.arrayBuffer();
  const database = await openDatabase();
  const id = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).put({
        id,
        name: file.name,
        type: file.type,
        lastModified: file.lastModified,
        bytes,
        expiresAt: Date.now() + HANDOFF_TTL_MS,
      } satisfies ExternalFileRecord);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('保存文件交接失败'));
      transaction.onabort = () => reject(transaction.error ?? new Error('文件交接事务已取消'));
    });
  } finally {
    database.close();
  }
  return id;
}

/** 读取并删除一次性交接，防止返回页面后重复导入同一文件。 */
export async function takeExternalFileHandoff(id: string): Promise<File | null> {
  if (!id || id.length > 100) return null;
  const database = await openDatabase();
  let record: ExternalFileRecord | undefined;
  try {
    record = await new Promise<ExternalFileRecord | undefined>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(id);
      let value: ExternalFileRecord | undefined;
      request.onsuccess = () => {
        value = request.result as ExternalFileRecord | undefined;
        store.delete(id);
      };
      transaction.oncomplete = () => resolve(value);
      transaction.onerror = () => reject(transaction.error ?? new Error('读取文件交接失败'));
      transaction.onabort = () => reject(transaction.error ?? new Error('文件交接事务已取消'));
    });
  } finally {
    database.close();
  }
  if (!record || record.expiresAt <= Date.now() || !(record.bytes instanceof ArrayBuffer)) return null;
  return new File([record.bytes], record.name, { type: record.type, lastModified: record.lastModified });
}
