import {
  calculateBlobSha256,
  calculateChunksSha256,
  getContiguousReceivedOffset,
  MINI_APP_FILE_CHUNK_SIZE,
  MINI_APP_FILE_PROTOCOL_VERSION,
  type MiniAppFileStartMessage,
} from './MiniAppP2PFileTransfer';

interface OutgoingTransfer {
  id: string;
  blob: Blob;
  name: string;
  mimeType: string;
  sha256: string;
  acknowledgedOffset: number;
  nextOffset: number;
  highestSentOffset: number;
  abortController: AbortController;
  complete?: () => void;
  rejectComplete?: (error: Error) => void;
}

interface IncomingTransfer {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  chunks: Map<number, ArrayBuffer>;
  pendingChunk: { offset: number; length: number } | null;
  lastProgressAt: number;
}

export interface MiniAppP2PFileTransferCallbacks {
  sendControl(message: Record<string, unknown>): void;
  sendBinary(data: ArrayBuffer): void;
  waitForConnection(signal: AbortSignal): Promise<void>;
  waitForWritable(signal: AbortSignal): Promise<void>;
  onProgress(id: string, direction: 'send' | 'receive', transferred: number, total: number): void;
  onTransfer(id: string, direction: 'send' | 'receive', status: 'started' | 'completed' | 'cancelled', message?: string): void;
  onFile(file: { id: string; name: string; mimeType: string; size: number; blob: Blob }): void;
  onError(error: Error): void;
}

/**
 * 文件传输状态独立于 PeerConnection。连接替换时只暂停 I/O，不销毁 Blob、
 * 已确认偏移和接收分片；会话重新认证后调用 notifyConnectionReady()。
 */
export class MiniAppP2PFileTransferManager {
  private outgoing: OutgoingTransfer | null = null;
  private incoming: IncomingTransfer | null = null;
  private connectionEpoch = 0;
  private connectionWaiters = new Set<() => void>();
  private ackWaiters = new Set<() => void>();
  private completed = new Map<string, string>();
  private readonly maxFileSize: number;

  constructor(
    private readonly callbacks: MiniAppP2PFileTransferCallbacks,
    maxFileSize: number,
  ) {
    this.maxFileSize = maxFileSize;
  }

  get hasActiveTransfer(): boolean {
    return Boolean(this.outgoing || this.incoming);
  }

  notifyConnectionReady(): void {
    this.connectionEpoch += 1;
    for (const resolve of this.connectionWaiters) resolve();
    this.connectionWaiters.clear();
  }

  async sendFile(blob: Blob, name: string, id: string): Promise<void> {
    if (this.outgoing) throw new Error('当前已有文件正在发送，请稍后再试');
    if (!(blob instanceof Blob) || blob.size <= 0 || blob.size > this.maxFileSize) {
      throw new Error('文件为空或超过 ' + Math.floor(this.maxFileSize / (1024 * 1024)) + ' MB 限制');
    }
    const transfer: OutgoingTransfer = {
      id, blob, name, mimeType: blob.type || 'application/octet-stream',
      sha256: await calculateBlobSha256(blob), acknowledgedOffset: 0, nextOffset: 0,
      highestSentOffset: 0, abortController: new AbortController(),
    };
    this.outgoing = transfer;
    this.callbacks.onTransfer(id, 'send', 'started');
    let announcedEpoch = -1;
    let lastProgressAt = 0;
    try {
      while (transfer.acknowledgedOffset < blob.size) {
        await this.callbacks.waitForConnection(transfer.abortController.signal);
        if (announcedEpoch !== this.connectionEpoch) {
          try { this.sendStart(transfer); }
          catch { await this.callbacks.waitForConnection(transfer.abortController.signal); continue; }
          announcedEpoch = this.connectionEpoch;
          transfer.nextOffset = transfer.acknowledgedOffset;
        }
        if (transfer.nextOffset - transfer.acknowledgedOffset >= 64 * 1024) {
          await this.waitForAck(transfer, transfer.acknowledgedOffset + MINI_APP_FILE_CHUNK_SIZE);
          continue;
        }
        try { await this.callbacks.waitForWritable(transfer.abortController.signal); }
        catch (error) {
          if (transfer.abortController.signal.aborted) throw error;
          await this.callbacks.waitForConnection(transfer.abortController.signal);
          announcedEpoch = -1;
          continue;
        }
        const offset = transfer.nextOffset;
        const chunk = await blob.slice(offset, Math.min(offset + MINI_APP_FILE_CHUNK_SIZE, blob.size)).arrayBuffer();
        if (this.outgoing !== transfer) throw new Error('文件发送任务已结束');
        try {
          this.callbacks.sendControl({ type: 'file-chunk', id, offset, length: chunk.byteLength });
          this.callbacks.sendBinary(chunk);
          transfer.nextOffset = offset + chunk.byteLength;
          transfer.highestSentOffset = Math.max(transfer.highestSentOffset, transfer.nextOffset);
        } catch {
          // 当前连接已失效；不推进偏移，等待新 DataChannel 后重发同一分片。
          await this.callbacks.waitForConnection(transfer.abortController.signal);
          announcedEpoch = -1;
          continue;
        }
        const now = Date.now();
        if (now - lastProgressAt >= 100) {
          lastProgressAt = now;
          this.callbacks.onProgress(id, 'send', transfer.acknowledgedOffset, blob.size);
        }
      }

      let completed = false;
      const completion = this.waitForComplete(transfer);
      while (!completed) {
        await this.callbacks.waitForConnection(transfer.abortController.signal);
        if (announcedEpoch !== this.connectionEpoch) {
          try { this.sendStart(transfer); }
          catch { await this.callbacks.waitForConnection(transfer.abortController.signal); continue; }
          announcedEpoch = this.connectionEpoch;
        }
        try { this.callbacks.sendControl({ type: 'file-end', id, sha256: transfer.sha256 }); }
        catch { announcedEpoch = -1; continue; }
        const epoch = this.connectionEpoch;
        const changed = this.waitForEpochChange(epoch, transfer.abortController.signal);
        const result = await Promise.race([completion.then(() => 'complete' as const), changed.then(() => 'reconnect' as const)]);
        completed = result === 'complete';
        if (!completed) announcedEpoch = -1;
      }
      this.callbacks.onProgress(id, 'send', blob.size, blob.size);
      this.callbacks.onTransfer(id, 'send', 'completed');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.callbacks.onTransfer(id, 'send', 'cancelled', message);
      throw error;
    } finally {
      if (this.outgoing === transfer) this.outgoing = null;
    }
  }

  handleControl(message: Record<string, unknown>): boolean {
    const id = message['id'];
    if (typeof id !== 'string') return false;
    switch (message['type']) {
      case 'file-start':
        this.handleFileStart(message);
        return true;
      case 'file-chunk':
        if (this.incoming?.id === id && Number.isSafeInteger(message['offset'])
          && Number.isSafeInteger(message['length'])) {
          this.incoming.pendingChunk = { offset: message['offset'] as number, length: message['length'] as number };
        }
        return true;
      case 'file-ack':
      case 'file-resume':
        this.handleAck(id, message['receivedOffset']);
        return true;
      case 'file-end':
        void this.finishIncoming(id, message['sha256']).catch((error: unknown) => {
          this.callbacks.onError(error instanceof Error ? error : new Error(String(error)));
        });
        return true;
      case 'file-complete':
        if (this.outgoing?.id === id && message['sha256'] === this.outgoing.sha256) {
          this.outgoing.complete?.();
        }
        return true;
      case 'file-cancel':
        if (this.incoming?.id === id) {
          this.incoming = null;
          this.callbacks.onTransfer(id, 'receive', 'cancelled', '对方取消了文件发送');
        }
        if (this.outgoing?.id === id) this.cancelOutgoing('对方取消了文件发送');
        return true;
      default:
        return false;
    }
  }

  async handleBinary(data: ArrayBuffer | Blob): Promise<void> {
    const incoming = this.incoming;
    const pending = incoming?.pendingChunk;
    if (!incoming || !pending) return;
    incoming.pendingChunk = null;
    const chunk = data instanceof Blob ? await data.arrayBuffer() : data;
    if (this.incoming !== incoming) return;
    if (chunk.byteLength !== pending.length || chunk.byteLength > MINI_APP_FILE_CHUNK_SIZE
      || pending.offset < 0 || pending.offset + chunk.byteLength > incoming.size
      || pending.offset % MINI_APP_FILE_CHUNK_SIZE !== 0) {
      throw new Error('收到无效的文件分片');
    }
    const expectedLength = Math.min(MINI_APP_FILE_CHUNK_SIZE, incoming.size - pending.offset);
    if (chunk.byteLength !== expectedLength) throw new Error('文件分片长度异常');
    // 同一偏移重复到达时覆盖原分片，确保 ACK 丢失后的重发不会重复拼接。
    incoming.chunks.set(pending.offset, chunk);
    const receivedOffset = getContiguousReceivedOffset(incoming.chunks, incoming.size);
    this.callbacks.sendControl({ type: 'file-ack', id: incoming.id, receivedOffset });
    const now = Date.now();
    if (now - incoming.lastProgressAt >= 100 || receivedOffset === incoming.size) {
      incoming.lastProgressAt = now;
      this.callbacks.onProgress(incoming.id, 'receive', receivedOffset, incoming.size);
    }
  }

  cancelAll(message = '文件传输已取消'): void {
    this.cancelOutgoing(message);
    const incoming = this.incoming;
    this.incoming = null;
    if (incoming) this.callbacks.onTransfer(incoming.id, 'receive', 'cancelled', message);
  }

  private sendStart(transfer: OutgoingTransfer): void {
    const message: MiniAppFileStartMessage = {
      type: 'file-start', version: MINI_APP_FILE_PROTOCOL_VERSION, id: transfer.id,
      name: transfer.name, mimeType: transfer.mimeType, size: transfer.blob.size,
      chunkSize: MINI_APP_FILE_CHUNK_SIZE, sha256: transfer.sha256,
    };
    this.callbacks.sendControl(message as unknown as Record<string, unknown>);
  }

  private handleFileStart(message: Record<string, unknown>): void {
    const { id, name, mimeType, size, sha256, version, chunkSize } = message;
    if (typeof id !== 'string' || typeof name !== 'string' || typeof mimeType !== 'string'
      || typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 || size > this.maxFileSize
      || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)
      || version !== MINI_APP_FILE_PROTOCOL_VERSION || chunkSize !== MINI_APP_FILE_CHUNK_SIZE) {
      throw new Error('收到不支持或无效的文件传输请求');
    }
    const completedDigest = this.completed.get(id);
    if (completedDigest) {
      if (completedDigest !== sha256) throw new Error('已完成文件的校验信息不一致');
      this.callbacks.sendControl({ type: 'file-complete', id, sha256 });
      return;
    }
    if (this.incoming?.id === id) {
      if (this.incoming.size !== size || this.incoming.sha256 !== sha256) throw new Error('续传文件信息不一致');
    } else {
      if (this.incoming) throw new Error('当前已有文件正在接收');
      this.incoming = {
        id, name: this.safeFileName(name), mimeType, size, sha256,
        chunks: new Map(), pendingChunk: null, lastProgressAt: 0,
      };
      this.callbacks.onTransfer(id, 'receive', 'started');
    }
    const receivedOffset = getContiguousReceivedOffset(this.incoming.chunks, this.incoming.size);
    this.callbacks.sendControl({ type: 'file-ack', id, receivedOffset });
  }

  private handleAck(id: string, value: unknown): void {
    const transfer = this.outgoing;
    if (!transfer || transfer.id !== id || typeof value !== 'number'
      || !Number.isSafeInteger(value) || value < transfer.acknowledgedOffset
      || value > transfer.highestSentOffset || value > transfer.blob.size) return;
    transfer.acknowledgedOffset = value;
    for (const resolve of this.ackWaiters) resolve();
    this.ackWaiters.clear();
    this.callbacks.onProgress(id, 'send', value, transfer.blob.size);
  }

  private async finishIncoming(id: string, expectedDigest: unknown): Promise<void> {
    const incoming = this.incoming;
    if (!incoming || incoming.id !== id) return;
    const receivedOffset = getContiguousReceivedOffset(incoming.chunks, incoming.size);
    if (receivedOffset !== incoming.size || expectedDigest !== incoming.sha256) {
      this.callbacks.sendControl({ type: 'file-ack', id, receivedOffset });
      return;
    }
    const digest = await calculateChunksSha256(incoming.chunks, incoming.size, incoming.mimeType);
    if (digest !== incoming.sha256) {
      this.incoming = null;
      this.callbacks.onTransfer(id, 'receive', 'cancelled', '文件 SHA-256 校验失败');
      this.callbacks.sendControl({ type: 'file-cancel', id });
      return;
    }
    const blob = new Blob(Array.from(incoming.chunks.entries()).sort((a, b) => a[0] - b[0]).map(([, chunk]) => chunk), {
      type: incoming.mimeType,
    });
    this.incoming = null;
    this.completed.set(id, digest);
    if (this.completed.size > 8) this.completed.delete(this.completed.keys().next().value as string);
    this.callbacks.sendControl({ type: 'file-complete', id, sha256: digest });
    this.callbacks.onProgress(id, 'receive', incoming.size, incoming.size);
    this.callbacks.onTransfer(id, 'receive', 'completed');
    this.callbacks.onFile({ id, name: incoming.name, mimeType: incoming.mimeType, size: incoming.size, blob });
  }

  private waitForAck(transfer: OutgoingTransfer, target: number): Promise<void> {
    if (transfer.acknowledgedOffset >= target || transfer.abortController.signal.aborted) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const signal = transfer.abortController.signal;
      const onAbort = (): void => {
        this.ackWaiters.delete(onAck);
        reject(new Error('文件传输已取消'));
      };
      const onAck = (): void => {
        if (transfer.acknowledgedOffset < target && !signal.aborted) return;
        signal.removeEventListener('abort', onAbort);
        this.ackWaiters.delete(onAck);
        resolve();
      };
      this.ackWaiters.add(onAck);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private waitForEpochChange(epoch: number, signal: AbortSignal): Promise<void> {
    if (this.connectionEpoch !== epoch || signal.aborted) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const onReady = (): void => {
        if (this.connectionEpoch === epoch && !signal.aborted) return;
        this.connectionWaiters.delete(onReady);
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = (): void => {
        this.connectionWaiters.delete(onReady);
        reject(new Error('文件传输已取消'));
      };
      this.connectionWaiters.add(onReady);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private waitForComplete(transfer: OutgoingTransfer): Promise<void> {
    return new Promise((resolve, reject) => {
      transfer.complete = resolve;
      transfer.rejectComplete = reject;
      transfer.abortController.signal.addEventListener('abort', () => reject(new Error('文件传输已取消')), { once: true });
    });
  }

  private cancelOutgoing(message: string): void {
    const transfer = this.outgoing;
    if (!transfer) return;
    transfer.abortController.abort();
    transfer.rejectComplete?.(new Error(message));
    this.outgoing = null;
    this.callbacks.onTransfer(transfer.id, 'send', 'cancelled', message);
  }

  private safeFileName(name: string): string {
    const value = name.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120);
    if (!value || value === '.' || value === '..') throw new Error('文件名无效');
    return value;
  }
}
