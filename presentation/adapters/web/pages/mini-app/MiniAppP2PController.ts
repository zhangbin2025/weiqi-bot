import { MiniAppP2PSession, type MiniAppP2PSessionEvent as SessionEvent, type MiniAppP2PFile } from '../../../../../application/mini-app/MiniAppP2PSession';
import type { MiniAppP2PApi, MiniAppP2PEvent } from '../../../../../application/mini-app/MiniAppTypes';

const MAX_STORED_FILES = 20;
const MAX_STORED_BYTES = 100 * 1024 * 1024;

/** 小程序专属 P2P 会话和临时接收文件管理器。 */
export class MiniAppP2PController {
  private readonly sessions = new Map<string, MiniAppP2PSession>();
  private readonly fileBlobs = new Map<string, { blob: Blob; name: string }>();
  private readonly listeners = new Set<(event: MiniAppP2PEvent) => void>();
  private storedBytes = 0;
  private disposed = false;

  createApi(): MiniAppP2PApi {
    return {
      create: async (requestedRoomId) => {
        const sessionId = crypto.randomUUID();
        const roomId = requestedRoomId ?? Array.from(crypto.getRandomValues(new Uint8Array(4)), value => 'abcdefghijklmnopqrstuvwxyz0123456789'[value % 36]).join('');
        if (!/^[a-z0-9]{4}$/.test(roomId)) throw new Error('房间号必须是 4 位数字或小写英文字母');
        const secret = roomId;
        await this.openSession(sessionId, 'host', roomId, secret);
        return { sessionId, roomId, secret };
      },
      join: async (roomId, secret) => {
        if (!/^[a-z0-9]{4}$/.test(roomId) || secret !== roomId) throw new Error('房间号无效');
        const sessionId = crypto.randomUUID();
        await this.openSession(sessionId, 'guest', roomId, secret);
        return { sessionId };
      },
      sendMessage: async (sessionId, text) => this.getSession(sessionId).sendMessage(text),
      sendFile: async (sessionId, file, name) => {
        if (!(file instanceof Blob)) throw new Error('发送内容必须是文件');
        await this.getSession(sessionId).sendFile(file, name);
      },
      download: async (fileId) => this.download(fileId),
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
      const fileId = crypto.randomUUID();
      if (!this.storeFile(fileId, event.file)) {
        this.emit({ type: 'error', sessionId, message: '接收文件暂存空间已满，请先下载或刷新页面' });
        return;
      }
      this.emit({
        type: 'file', sessionId, fileId,
        name: event.file.name, mimeType: event.file.mimeType, size: event.file.size,
      });
      return;
    }
    this.emit({ ...event, sessionId } as MiniAppP2PEvent);
  }

  private storeFile(fileId: string, file: MiniAppP2PFile): boolean {
    if (this.fileBlobs.size >= MAX_STORED_FILES || this.storedBytes + file.size > MAX_STORED_BYTES) return false;
    this.fileBlobs.set(fileId, { blob: file.blob, name: file.name });
    this.storedBytes += file.size;
    return true;
  }

  private download(fileId: string): void {
    this.assertActive();
    const item = this.fileBlobs.get(fileId);
    if (!item) throw new Error('文件不存在或页面已关闭');
    const url = URL.createObjectURL(item.blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = item.name;
    anchor.style.display = 'none';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    this.storedBytes -= item.blob.size;
    this.fileBlobs.delete(fileId);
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
