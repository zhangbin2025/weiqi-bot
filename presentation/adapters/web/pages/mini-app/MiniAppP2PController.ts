import { MiniAppP2PSession, MINI_APP_SIGNALING_URL, type MiniAppP2PSessionEvent as SessionEvent, type MiniAppP2PFile } from '../../../../../application/mini-app/MiniAppP2PSession';
import type { MiniAppP2PApi, MiniAppP2PEvent, MiniAppRoomState } from '../../../../../application/mini-app/MiniAppTypes';
import { WebFileExporter } from '../../../../../infrastructure/utils/export/WebFileExporter';
import type { MiniAppAudioController } from './MiniAppAudioController';

const MAX_STORED_FILES = 20;
const MAX_STORED_BYTES = 100 * 1024 * 1024;
const RECEIVED_FILE_DB = 'weiqi-mini-app-p2p-files';
const RECEIVED_FILE_STORE = 'files';
interface PersistedReceivedFile { id: string; blob: Blob; name: string; mimeType: string; }

function openReceivedFileDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('当前浏览器不支持本地文件库'));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(RECEIVED_FILE_DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(RECEIVED_FILE_STORE)) {
        request.result.createObjectStore(RECEIVED_FILE_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('无法打开本地文件库'));
    request.onblocked = () => reject(new Error('本地文件库正在被其他页面占用'));
  });
}

async function persistReceivedFile(file: PersistedReceivedFile): Promise<void> {
  // 请求浏览器尽可能保留此站点的本地文件数据；即使未获持久化授权，仍继续写入 IndexedDB。
  if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
    try { await navigator.storage.persist(); } catch { /* IndexedDB 写入仍会继续 */ }
  }
  const db = await openReceivedFileDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(RECEIVED_FILE_STORE, 'readwrite');
      transaction.objectStore(RECEIVED_FILE_STORE).put(file);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error('文件写入本地文件库失败'));
      transaction.onabort = () => reject(transaction.error || new Error('文件写入本地文件库已中止'));
    });
  } finally { db.close(); }
}

async function readReceivedFile(id: string): Promise<PersistedReceivedFile | null> {
  const db = await openReceivedFileDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(RECEIVED_FILE_STORE, 'readonly').objectStore(RECEIVED_FILE_STORE).get(id);
      request.onsuccess = () => resolve((request.result as PersistedReceivedFile | undefined) ?? null);
      request.onerror = () => reject(request.error || new Error('读取本地文件失败'));
    });
  } finally { db.close(); }
}

/** 小程序专属 P2P 会话和临时接收文件管理器。 */
export class MiniAppP2PController {
  private readonly sessions = new Map<string, MiniAppP2PSession>();
  private readonly fileBlobs = new Map<string, { blob: Blob; name: string }>();
  private readonly listeners = new Set<(event: MiniAppP2PEvent) => void>();
  private readonly fileExporter = new WebFileExporter();
  private storedBytes = 0;
  private disposed = false;

  constructor(private readonly audio?: MiniAppAudioController) {}

  createApi(): MiniAppP2PApi {
    return {
      getRoomState: async (roomId) => this.requestRoomState(roomId, 'GET'),
      putRoomState: async (roomId, expectedVersion, data) => {
        if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) throw new Error('房间状态版本无效');
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('房间状态必须是对象');
        return this.requestRoomState(roomId, 'PUT', { expectedVersion, data });
      },
      deleteRoomState: async (roomId, expectedVersion) => {
        if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) throw new Error('房间状态版本无效');
        const result = await this.requestRoomState(roomId, 'DELETE', { expectedVersion });
        return { roomId: result.roomId, version: result.version, deleted: true as const };
      },
      create: async (requestedRoomId) => {
        const sessionId = crypto.randomUUID();
        const roomId = requestedRoomId ?? Array.from(crypto.getRandomValues(new Uint8Array(4)), value => 'abcdefghijklmnopqrstuvwxyz0123456789'[value % 36]).join('');
        if (!/^[a-z0-9]{4}$/.test(roomId)) throw new Error('房间号必须是 4 位数字或小写英文字母');
        const secret = roomId;
        await this.openSession(sessionId, 'host', roomId, secret);
        return { sessionId, roomId, secret };
      },
      join: async (roomId, secret) => {
        const sessionId = crypto.randomUUID();
        await this.openSession(sessionId, 'guest', roomId, secret);
        return { sessionId };
      },
      sendMessage: async (sessionId, text) => this.getSession(sessionId).sendMessage(text),
      sendFile: async (sessionId, file, name) => {
        if (!(file instanceof Blob)) throw new Error('发送内容必须是文件');
        return this.getSession(sessionId).sendFile(file, name);
      },
      sendAudio: async (sessionId, recordId) => {
        if (!this.audio) throw new Error('宿主未提供语音发送能力');
        const recording = await this.audio.getRecordingForTransfer(recordId);
        return this.getSession(sessionId).sendFile(recording.blob, recording.name);
      },
      pauseFile: async (sessionId, transferId) => this.getSession(sessionId).pauseFile(transferId),
      resumeFile: async (sessionId, transferId) => this.getSession(sessionId).resumeFile(transferId),
      cancelFile: async (sessionId, transferId) => this.getSession(sessionId).cancelFile(transferId),
      download: async (fileId) => this.download(fileId),
      openFile: async (filename, mimeType) => {
        const result = await this.fileExporter.openDownloadedFile(filename, mimeType);
        if (!result.success) throw new Error(result.error || '无法打开文件');
      },
      disconnect: async (sessionId) => this.closeSession(sessionId),
      onEvent: (listener) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const session of this.sessions.values()) session.disconnect();
    this.sessions.clear();
    this.fileBlobs.clear();
    this.listeners.clear();
    this.storedBytes = 0;
  }

  private async requestRoomState(
    roomId: string,
    method: 'GET' | 'PUT' | 'DELETE',
    body?: Record<string, unknown>,
  ): Promise<MiniAppRoomState> {
    this.assertActive();
    if (!/^[a-z0-9]{4}$/.test(roomId)) throw new Error('房间号必须是 4 位数字或小写英文字母');
    const baseUrl = MINI_APP_SIGNALING_URL.replace(/^wss:/, 'https:').replace(/\/ws\/signal$/, '');
    const response = await fetch(`${baseUrl}/rooms/${encodeURIComponent(roomId)}/state`, {
      method,
      cache: 'no-store',
      credentials: 'omit',
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    let payload: Record<string, unknown>;
    try {
      const parsed: unknown = await response.json();
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid response');
      payload = parsed as Record<string, unknown>;
    } catch {
      throw new Error(`房间状态服务返回无效数据（HTTP ${response.status}）`);
    }
    if (!response.ok) {
      if (response.status === 409) {
        const version = Number.isSafeInteger(payload['version']) ? payload['version'] : '未知';
        throw new Error(`房间状态已被其他成员更新，请刷新后重试（当前版本：${version}）`);
      }
      const detail = typeof payload['error'] === 'string' ? payload['error'] : response.statusText;
      throw new Error(`房间状态请求失败（HTTP ${response.status}）：${detail}`);
    }
    if (typeof payload['roomId'] !== 'string' || typeof payload['version'] !== 'number'
      || typeof payload['deleted'] !== 'boolean') {
      throw new Error('房间状态服务响应字段不完整');
    }
    return {
      roomId: payload['roomId'],
      version: payload['version'],
      data: payload['data'] && typeof payload['data'] === 'object' && !Array.isArray(payload['data'])
        ? payload['data'] as Record<string, unknown> : null,
      deleted: payload['deleted'],
      updatedAt: typeof payload['updatedAt'] === 'string' ? payload['updatedAt'] : null,
    };
  }

  private async openSession(
    sessionId: string,
    role: 'host' | 'guest',
    roomId: string,
    secret: string,
  ): Promise<void> {
    this.assertActive();
    if (this.sessions.size >= 1) throw new Error('一个小程序页面暂时只支持一个 P2P 会话');
    const session = new MiniAppP2PSession({ role, roomId, secret });
    this.sessions.set(sessionId, session);
    session.on((event) => this.forwardEvent(sessionId, event));
    try {
      await session.connect();
    } catch (error) {
      this.closeSession(sessionId);
      throw error;
    }
  }

  private forwardEvent(sessionId: string, event: SessionEvent): void {
    if (this.disposed) return;
    if (event.type === 'file') {
      void this.saveReceivedFile(sessionId, event.file);
      return;
    }
    this.emit({ ...event, sessionId } as MiniAppP2PEvent);
  }

  private async saveReceivedFile(sessionId: string, file: MiniAppP2PFile): Promise<void> {
    const fileId = crypto.randomUUID();
    const nativeHost = this.fileExporter.isNativeEnvironment();
    const extensionMimeTypes: Record<string, string> = {
      webm: 'audio/webm', m4a: 'audio/mp4', mp3: 'audio/mpeg',
      wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg',
      aac: 'audio/aac', opus: 'audio/opus',
    };
    const extension = file.name.split('.').pop()?.toLowerCase() || '';
    const audioMimeType = file.mimeType.toLowerCase().startsWith('audio/') ? file.mimeType
      : file.blob.type.toLowerCase().startsWith('audio/') ? file.blob.type
        : extensionMimeTypes[extension] || '';
    const isAudio = !!audioMimeType;
    let audioRecordId: string | undefined;
    let audioDurationMs: number | undefined;
    let saved = false;
    let savedName = file.name;
    let saveError: string | undefined;

    if (isAudio && this.audio) {
      try {
        const record = await this.audio.importReceivedFile(file.blob, file.name, audioMimeType);
        audioRecordId = record.id;
        audioDurationMs = record.durationMs;
        saved = true;
      } catch (error) {
        saveError = error instanceof Error ? error.message : String(error);
      }
    }

    if (nativeHost) {
      try {
        const result = await this.fileExporter.exportBlobToDownloads(file.blob, file.name);
        if (result.success) {
          saved = true;
          if (result.path) {
            const normalizedPath = result.path.replace(/\\\\/g, '/');
            savedName = normalizedPath.slice(normalizedPath.lastIndexOf('/') + 1) || file.name;
          }
        } else if (!audioRecordId) {
          saveError = result.error || '文件保存失败';
        }
      } catch (error) {
        if (!audioRecordId) saveError = error instanceof Error ? error.message : String(error);
      }
    } else if (!audioRecordId && !saved) {
      try {
        await persistReceivedFile({ id: fileId, blob: file.blob, name: file.name, mimeType: file.mimeType });
        saved = true;
      } catch (error) {
        saveError = error instanceof Error ? error.message : String(error);
      }
    }

    if (this.disposed) return;
    let fileAvailable = !nativeHost && saved && !audioRecordId;
    if (!saved) {
      fileAvailable = this.storeFile(fileId, file);
      if (!fileAvailable) saveError = (saveError ? saveError + '；' : '') + '接收文件暂存空间已满';
    }
    this.emit({
      type: 'file', sessionId,
      ...(fileAvailable ? { fileId } : {}),
      ...(audioRecordId ? { audioRecordId } : {}),
      ...(audioDurationMs !== undefined ? { durationMs: audioDurationMs } : {}),
      name: savedName, mimeType: audioMimeType || file.mimeType, size: file.size, saved,
      ...(saveError ? { saveError } : {}),
    });
  }

  private storeFile(fileId: string, file: MiniAppP2PFile): boolean {
    if (this.fileBlobs.size >= MAX_STORED_FILES || this.storedBytes + file.size > MAX_STORED_BYTES) return false;
    this.fileBlobs.set(fileId, { blob: file.blob, name: file.name });
    this.storedBytes += file.size;
    return true;
  }

  private async download(fileId: string): Promise<void> {
    this.assertActive();
    const persisted = await readReceivedFile(fileId).catch(() => null);
    const item = persisted ?? this.fileBlobs.get(fileId);
    if (!item) throw new Error('文件不存在或本地文件库中已不可用');
    const result = await this.fileExporter.exportBlob(item.blob, item.name);
    if (!result.success) throw new Error(result.error || '文件另存为失败');
    // IndexedDB 中的原件独立于聊天消息，另存为后仍保留。
    if (!persisted) {
      this.storedBytes -= item.blob.size;
      this.fileBlobs.delete(fileId);
    }
  }

  private closeSession(sessionId: string): void {
    this.sessions.get(sessionId)?.disconnect();
    this.sessions.delete(sessionId);
  }

  private getSession(sessionId: string): MiniAppP2PSession {
    this.assertActive();
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('P2P 会话不存在');
    return session;
  }

  private emit(event: MiniAppP2PEvent): void {
    for (const listener of this.listeners) { try { listener(event); } catch { /* 事件订阅者不能中断 P2P 传输 */ } }
  }

  private assertActive(): void {
    if (this.disposed) throw new Error('P2P 控制器已关闭');
  }
}
