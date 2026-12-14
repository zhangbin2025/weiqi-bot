/**
 * IndexedDB 辅助工具
 * @description 提供 IndexedDB 的底层操作封装
 */

/**
 * 打开或创建数据库
 */
export function openDatabase(
  dbName: string,
  storeName: string,
  version: number = 1
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timeout = globalThis.setTimeout(() => {
      fail(new Error(`打开 IndexedDB ${dbName}/${storeName} 超时：数据库升级可能被其他页面占用，请关闭其他应用页面后重试`));
    }, 8_000);

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timeout);
      reject(error);
    };
    const succeed = (db: IDBDatabase) => {
      if (settled) {
        db.close();
        return;
      }
      settled = true;
      globalThis.clearTimeout(timeout);
      // 其他标签页请求升级时，主动释放连接，避免长期阻塞版本升级。
      db.onversionchange = () => db.close();
      resolve(db);
    };
    const attachOpenErrors = (request: IDBOpenDBRequest, label: string) => {
      request.onerror = () => fail(new Error(`${label}: ${request.error?.message ?? '未知 IndexedDB 错误'}`));
      request.onblocked = () => fail(new Error(`打开 IndexedDB ${dbName}/${storeName} 被其他页面阻塞。请关闭其他打开此应用的标签页后重试。`));
    };

    // 先打开现有数据库，读取当前版本与 object store 清单。
    const checkRequest = indexedDB.open(dbName);
    attachOpenErrors(checkRequest, `检查 IndexedDB ${dbName} 失败`);

    checkRequest.onsuccess = () => {
      const existingDb = checkRequest.result;
      const existingVersion = existingDb.version;
      const hasStore = existingDb.objectStoreNames.contains(storeName);
      existingDb.close();

      if (hasStore) {
        const request = indexedDB.open(dbName, existingVersion);
        attachOpenErrors(request, `打开 IndexedDB ${dbName} 失败`);
        request.onsuccess = () => succeed(request.result);
        return;
      }

      // 目标 store 不存在时只升级一次版本，并在升级事务中创建。
      const upgradeRequest = indexedDB.open(dbName, existingVersion + 1);
      attachOpenErrors(upgradeRequest, `升级 IndexedDB ${dbName} 失败`);
      upgradeRequest.onupgradeneeded = () => {
        const db = upgradeRequest.result;
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName, { keyPath: 'id' });
        }
      };
      upgradeRequest.onsuccess = () => succeed(upgradeRequest.result);
    };
  });
}

/**
 * 获取对象存储
 */
export function getObjectStore(
  db: IDBDatabase,
  storeName: string,
  mode: IDBTransactionMode
): IDBObjectStore {
  const transaction = db.transaction(storeName, mode);
  return transaction.objectStore(storeName);
}

/**
 * 执行 IDBRequest 并返回 Promise
 */
export function promisifyRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };

    request.onerror = () => {
      reject(new Error(`Request failed: ${request.error}`));
    };
  });
}

/**
 * 执行事务并返回 Promise
 */
export function promisifyTransaction(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => {
      resolve();
    };

    transaction.onerror = () => {
      reject(new Error(`Transaction failed: ${transaction.error}`));
    };
  });
}

/**
 * 匹配 where 条件
 */
export function matchWhere<T>(
  doc: T,
  where: Record<string, unknown>
): boolean {
  for (const [key, value] of Object.entries(where)) {
    const docValue = (doc as Record<string, unknown>)[key];
    if (docValue !== value) {
      return false;
    }
  }
  return true;
}

/**
 * 排序文档
 */
export function sortDocuments<T>(
  documents: T[],
  orderBy: string,
  direction: 'asc' | 'desc' = 'asc'
): T[] {
  const factor = direction === 'desc' ? -1 : 1;

  return documents.sort((a, b) => {
    const aVal = (a as Record<string, unknown>)[orderBy];
    const bVal = (b as Record<string, unknown>)[orderBy];

    if ((aVal as number) < (bVal as number)) return -1 * factor;
    if ((aVal as number) > (bVal as number)) return 1 * factor;
    return 0;
  });
}

/**
 * 分页文档
 */
export function paginateDocuments<T>(
  documents: T[],
  offset?: number,
  limit?: number
): T[] {
  let result = documents;

  if (offset !== undefined && offset > 0) {
    result = result.slice(offset);
  }

  if (limit !== undefined && limit > 0) {
    result = result.slice(0, limit);
  }

  return result;
}
