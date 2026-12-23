const DB_NAME = 'weiqi-external-file-handoffs';
const STORE_NAME = 'files';
const HANDOFF_TTL_MS = 30 * 60 * 1000;
interface ExternalFileRecord { id: string; file: File; expiresAt: number; }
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
  const database = await openDatabase();
  const id = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).put({ id, file, expiresAt: Date.now() + HANDOFF_TTL_MS } satisfies ExternalFileRecord);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('保存文件交接失败'));
    transaction.onabort = () => reject(transaction.error ?? new Error('文件交接事务已取消'));
  });
  database.close();
  return id;
}
/** 读取并删除一次性交接，防止返回页面后重复导入同一文件。 */
export async function takeExternalFileHandoff(id: string): Promise<File | null> {
  if (!id || id.length > 100) return null;
  const database = await openDatabase();
  const record = await new Promise<ExternalFileRecord | undefined>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(id);
    let value: ExternalFileRecord | undefined;
    request.onsuccess = () => { value = request.result as ExternalFileRecord | undefined; store.delete(id); };
    transaction.oncomplete = () => resolve(value);
    transaction.onerror = () => reject(transaction.error ?? new Error('读取文件交接失败'));
    transaction.onabort = () => reject(transaction.error ?? new Error('文件交接事务已取消'));
  });
  database.close();
  if (!record || record.expiresAt <= Date.now() || !(record.file instanceof File)) return null;
  return record.file;
}
