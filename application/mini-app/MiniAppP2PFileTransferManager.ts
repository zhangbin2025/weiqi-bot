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
  completedByReceiver: boolean;
  paused: boolean;
  cancelled: boolean;
  cancelMessage?: string;
}

interface IncomingTransfer {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  chunks: Map<number, ArrayBuffer>;
  pendingChunk: { offset: number; length: number } | null;
  finalizing: boolean;
  lastProgressAt: number;
}

export interface MiniAppP2PFileTransferCallbacks {
  sendControl(message: Record<string, unknown>): void;
  sendBinary(data: ArrayBuffer): void;
  waitForConnection(signal: AbortSignal): Promise<void>;
  waitForWritable(signal: AbortSignal): Promise<void>;
  onProgress(id: string, direction: 'send' | 'receive', transferred: number, total: number): void;
  onTransfer(id: string, direction: 'send' | 'receive', status: 'started' | 'completed' | 'cancelled' | 'failed' | 'paused' | 'resumed', message?: string): void;
  onFile(file: { id: string; name: string; mimeType: string; size: number; blob: Blob }): void;
  onError(error: Error): void;
}

/**
 * 文件传输状态独立于 PeerConnection。连接替换时只暂停 I/O，不销毁 Blob、
 * 已确认偏移和接收分片；会话重新认证后调用 notifyConnectionReady()。
 */
export class MiniAppP2PFileTransferManager {
  private outgoing: OutgoingTransfer | null = null;
  private preparingOutgoing = false;
  private preparingAbortController: AbortController | null = null;
  private preparingId: string | null = null;
  private incoming: IncomingTransfer | null = null;
  private connectionEpoch = 0;
  private ackWaiters = new Set<() => void>();
  private pauseWaiters = new Set<() => void>();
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

  get hasOutgoingTransfer(): boolean {
    return Boolean(this.outgoing || this.preparingOutgoing);
  }

  notifyConnectionReady(): void {
    this.connectionEpoch += 1;
    for (const resolve of this.ackWaiters) resolve();
    this.ackWaiters.clear();
  }

  async sendFile(blob: Blob, name: string, id: string): Promise<void> {
    if (this.outgoing || this.preparingOutgoing) throw new Error('当前已有文件正在发送，请稍后再试');
    if (!(blob instanceof Blob) || blob.size <= 0 || blob.size > this.maxFileSize) {
      throw new Error('文件为空或超过 ' + Math.floor(this.maxFileSize / (1024 * 1024)) + ' MB 限制');
    }
    this.preparingOutgoing = true;
    this.preparingId = id;
    const preparation = new AbortController();
    this.callbacks.onTransfer(id, 'send', 'started');
    this.preparingAbortController = preparation;
    let sha256: string;
    try {
      sha256 = await calculateBlobSha256(blob);
      if (preparation.signal.aborted) throw new Error('文件传输已取消');
    } catch (error) {
      if (!preparation.signal.aborted) {
        this.callbacks.onTransfer(id, 'send', 'failed', error instanceof Error ? error.message : String(error));
      }
      throw error;
    } finally {
      this.preparingOutgoing = false;
      this.preparingId = null;
      if (this.preparingAbortController === preparation) this.preparingAbortController = null;
    }
    const transfer: OutgoingTransfer = {
      id, blob, name, mimeType: blob.type || 'application/octet-stream',
      sha256, acknowledgedOffset: 0, nextOffset: 0,
      highestSentOffset: 0, abortController: preparation, completedByReceiver: false,
      paused: false, cancelled: false,
    };
    this.outgoing = transfer;
    let announcedEpoch = -1;
    let lastProgressAt = 0;
    try {
      while (transfer.acknowledgedOffset < blob.size) {
        await this.waitUntilResumed(transfer);
        await this.callbacks.waitForConnection(transfer.abortController.signal);
        if (announcedEpoch !== this.connectionEpoch) {
          try { this.sendStart(transfer); }
          catch (error) { this.callbacks.onError(error instanceof Error ? error : new Error(String(error))); await this.callbacks.waitForConnection(transfer.abortController.signal); continue; }
          announcedEpoch = this.connectionEpoch;
          transfer.nextOffset = transfer.acknowledgedOffset;
        }
        // A reconnect handshake may acknowledge the entire file while this loop
        // iteration is already in flight; do not emit an empty trailing chunk.
        if (transfer.acknowledgedOffset >= blob.size) continue;
        // All bytes may have been queued while the final cumulative ACK is still
        // in flight. Do not slice at EOF (Blob.slice(size, size) is an empty chunk);
        // wait for the ACK that confirms the last real chunk instead.
        if (transfer.nextOffset >= blob.size) {
          const epoch = this.connectionEpoch;
          const result = await this.waitForAck(transfer, blob.size, epoch);
          if (result === 'reconnect') announcedEpoch = -1;
          continue;
        }
        if (transfer.nextOffset - transfer.acknowledgedOffset >= 64 * 1024) {
          const epoch = this.connectionEpoch;
          const result = await this.waitForAck(transfer, transfer.acknowledgedOffset + MINI_APP_FILE_CHUNK_SIZE, epoch);
          if (result === 'reconnect') announcedEpoch = -1;
          continue;
        }
        try { await this.callbacks.waitForWritable(transfer.abortController.signal); }
        catch (error) {
          if (transfer.abortController.signal.aborted) throw error;
          this.callbacks.onError(error instanceof Error ? error : new Error(String(error)));
          await this.callbacks.waitForConnection(transfer.abortController.signal);
          announcedEpoch = -1;
          continue;
        }
        const offset = transfer.nextOffset;
        const chunk = await blob.slice(offset, Math.min(offset + MINI_APP_FILE_CHUNK_SIZE, blob.size)).arrayBuffer();
        await this.waitUntilResumed(transfer);
        if (this.outgoing !== transfer) throw new Error('文件发送任务已结束');
        if (announcedEpoch !== this.connectionEpoch) continue;
        // ACK may arrive while waiting for the writable buffer or reading the Blob.
        // Never send a stale chunk or an empty chunk at EOF after that ACK advances.
        if (transfer.acknowledgedOffset >= blob.size || offset < transfer.acknowledgedOffset) {
          transfer.nextOffset = Math.max(transfer.nextOffset, transfer.acknowledgedOffset);
          continue;
        }
        if (chunk.byteLength === 0) {
          throw new Error('文件分片为空，已阻止发送无效分片');
        }
        try {
          this.callbacks.sendControl({ type: 'file-chunk', id, offset, length: chunk.byteLength });
          this.callbacks.sendBinary(chunk);
          transfer.nextOffset = offset + chunk.byteLength;
          transfer.highestSentOffset = Math.max(transfer.highestSentOffset, transfer.nextOffset);
        } catch (error) {
          // 当前连接已失效；不推进偏移，等待新 DataChannel 后重发同一分片。
          this.callbacks.onError(error instanceof Error ? error : new Error(String(error)));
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

      while (!transfer.completedByReceiver) {
        await this.waitUntilResumed(transfer);
        await this.callbacks.waitForConnection(transfer.abortController.signal);
        if (announcedEpoch !== this.connectionEpoch) {
          try { this.sendStart(transfer); }
          catch (error) {
            this.callbacks.onError(error instanceof Error ? error : new Error(String(error)));
            await this.callbacks.waitForConnection(transfer.abortController.signal);
            continue;
          }
          announcedEpoch = this.connectionEpoch;
        }
        if (transfer.completedByReceiver) break;
        try { this.callbacks.sendControl({ type: 'file-end', id, sha256: transfer.sha256 }); }
        catch (error) {
          this.callbacks.onError(error instanceof Error ? error : new Error(String(error)));
          announcedEpoch = -1;
          continue;
        }
        if (!transfer.completedByReceiver) await this.waitBeforeCompletionRetry(transfer);
      }
      this.callbacks.onProgress(id, 'send', blob.size, blob.size);
      this.callbacks.onTransfer(id, 'send', 'completed');
    } catch (error) {
      const message = transfer.cancelled && transfer.cancelMessage
        ? transfer.cancelMessage : error instanceof Error ? error.message : String(error);
      this.callbacks.onTransfer(id, 'send', transfer.cancelled ? 'cancelled' : 'failed', message);
      throw error;
    } finally {
      if (this.outgoing === transfer) this.outgoing = null;
    }
  }

  pause(id: string): void {
    const transfer = this.outgoing;
    if (!transfer || transfer.id !== id || transfer.paused) throw new Error('找不到正在发送的文件任务');
    transfer.paused = true;
    this.callbacks.onTransfer(id, 'send', 'paused');
  }

  resume(id: string): void {
    const transfer = this.outgoing;
    if (!transfer || transfer.id !== id || !transfer.paused) throw new Error('文件任务当前未暂停');
    transfer.paused = false;
    for (const resolve of this.pauseWaiters) resolve();
    this.pauseWaiters.clear();
    this.callbacks.onTransfer(id, 'send', 'resumed');
  }

  cancel(id: string, message = '已取消文件发送'): void {
    if (this.preparingId === id && this.preparingAbortController) {
      this.sendControlSafely({ type: 'file-cancel', id });
      this.preparingAbortController.abort();
      this.callbacks.onTransfer(id, 'send', 'cancelled', message);
      return;
    }
    if (this.outgoing?.id !== id) throw new Error('找不到正在发送的文件任务');
    this.sendControlSafely({ type: 'file-cancel', id });
    this.cancelOutgoing(message);
  }

  handleControl(message: Record<string, unknown>): boolean {
    const id = message['id'];
    if (typeof id !== 'string') return false;
    switch (message['type']) {
      case 'file-start':
        this.handleFileStart(message);
        return true;
      case 'file-chunk':
        if (this.incoming?.id === id) {
          if (!Number.isSafeInteger(message['offset']) || !Number.isSafeInteger(message['length'])) {
            throw new Error('文件分片元数据无效');
          }
          const previousPending = this.incoming.pendingChunk;
          this.incoming.pendingChunk = { offset: message['offset'] as number, length: message['length'] as number };
          console.debug('[MiniAppP2P] file.chunk.meta', {
            id, offset: message['offset'], declaredLength: message['length'],
            fileSize: this.incoming.size, receivedChunks: this.incoming.chunks.size,
            previousPending: previousPending ? { ...previousPending } : null,
            pendingOverwritten: Boolean(previousPending), at: new Date().toISOString(),
          });
        }
        return true;
      case 'file-ack':
      case 'file-resume':
        this.handleAck(id, message['receivedOffset']);
        return true;
      case 'file-end': {
        const completedDigest = this.completed.get(id);
        if (completedDigest) {
          if (message['sha256'] !== completedDigest) throw new Error('已完成文件的校验信息不一致');
          this.sendControlSafely({ type: 'file-complete', id, sha256: completedDigest });
          return true;
        }
        void this.finishIncoming(id, message['sha256']).catch((error: unknown) => {
          const failure = error instanceof Error ? error : new Error(String(error));
          this.failTransfer(id, failure.message);
          this.callbacks.onError(failure);
        });
        return true;
      }
      case 'file-complete':
        if (this.outgoing?.id === id && message['sha256'] === this.outgoing.sha256) {
          this.outgoing.completedByReceiver = true;
        }
        return true;
      case 'file-pause':
        return true;
      case 'file-cancel':
        // 取消通知可能晚于本地接收状态清理到达。即使 incoming 已为空，
        // 也必须发出终态事件，让小程序清除仍显示的旧进度卡片。
        if (this.incoming?.id === id) this.incoming = null;
        this.callbacks.onTransfer(id, 'receive', 'cancelled', '对方取消了文件发送');
        this.sendControlSafely({ type: 'file-cancel-ack', id });
        if (this.outgoing?.id === id) this.cancelOutgoing('对方取消了文件发送');
        return true;
      case 'file-cancel-ack':
        return true;
      default:
        return false;
    }
  }

  async handleBinary(data: ArrayBuffer | Blob): Promise<void> {
    const incoming = this.incoming;
    const pending = incoming?.pendingChunk;
    if (!incoming || !pending) {
      console.warn('[MiniAppP2P] file.chunk.binary-without-meta', {
        hasIncoming: Boolean(incoming), incomingId: incoming?.id ?? null,
        binaryBytes: data instanceof Blob ? data.size : data.byteLength,
        at: new Date().toISOString(),
      });
      return;
    }
    incoming.pendingChunk = null;
    const chunk = data instanceof Blob ? await data.arrayBuffer() : data;
    if (this.incoming !== incoming) {
      console.warn('[MiniAppP2P] file.chunk.binary-after-transfer-replaced', {
        id: incoming.id, offset: pending.offset, declaredLength: pending.length,
        actualLength: chunk.byteLength, at: new Date().toISOString(),
      });
      return;
    }
    const expectedLength = Math.min(MINI_APP_FILE_CHUNK_SIZE, incoming.size - pending.offset);
    const invalidReasons: string[] = [];
    if (chunk.byteLength !== pending.length) invalidReasons.push('declared-length-mismatch');
    if (chunk.byteLength > MINI_APP_FILE_CHUNK_SIZE) invalidReasons.push('chunk-too-large');
    if (pending.offset < 0 || pending.offset + chunk.byteLength > incoming.size) invalidReasons.push('offset-out-of-range');
    if (pending.offset % MINI_APP_FILE_CHUNK_SIZE !== 0) invalidReasons.push('offset-not-aligned');
    if (chunk.byteLength !== expectedLength) invalidReasons.push('unexpected-chunk-length');
    if (invalidReasons.length) {
      console.error('[MiniAppP2P] file.chunk.invalid', {
        id: incoming.id, reasons: invalidReasons, offset: pending.offset,
        declaredLength: pending.length, actualLength: chunk.byteLength,
        expectedLength, chunkSize: MINI_APP_FILE_CHUNK_SIZE, fileSize: incoming.size,
        receivedChunks: incoming.chunks.size, contiguousReceivedOffset: getContiguousReceivedOffset(incoming.chunks, incoming.size),
        at: new Date().toISOString(),
      });
      throw new Error('收到无效的文件分片');
    }
    console.debug('[MiniAppP2P] file.chunk.binary', {
      id: incoming.id, offset: pending.offset, declaredLength: pending.length,
      actualLength: chunk.byteLength, expectedLength, receivedChunks: incoming.chunks.size,
      at: new Date().toISOString(),
    });
    // 同一偏移重复到达时覆盖原分片，确保 ACK 丢失后的重发不会重复拼接。
    incoming.chunks.set(pending.offset, chunk);
    const receivedOffset = getContiguousReceivedOffset(incoming.chunks, incoming.size);
    this.sendControlSafely({ type: 'file-ack', id: incoming.id, receivedOffset });
    const now = Date.now();
    if (now - incoming.lastProgressAt >= 100 || receivedOffset === incoming.size) {
      incoming.lastProgressAt = now;
      this.callbacks.onProgress(incoming.id, 'receive', receivedOffset, incoming.size);
    }
  }

  /** 仅终止指定文件任务，不影响同一会话中的消息或其他方向的传输。 */
  failTransfer(id: string, message: string): void {
    let matched = false;
    if (this.incoming?.id === id) {
      const incoming = this.incoming;
      this.incoming = null;
      matched = true;
      this.callbacks.onTransfer(id, 'receive', 'cancelled', message);
      this.sendControlSafely({ type: 'file-cancel', id });
    }
    if (this.outgoing?.id === id) {
      matched = true;
      this.cancelOutgoing(message);
      this.sendControlSafely({ type: 'file-cancel', id });
    }
    // 即使 file-start 本身无效、接收状态尚未建立，也通知发送端停止重试。
    if (!matched) this.sendControlSafely({ type: 'file-cancel', id });
  }

  /** 接收分片损坏时丢弃当前接收任务，保留 PeerConnection。 */
  failIncoming(message: string): void {
    const incoming = this.incoming;
    if (!incoming) return;
    this.incoming = null;
    this.callbacks.onTransfer(incoming.id, 'receive', 'cancelled', message);
    this.sendControlSafely({ type: 'file-cancel', id: incoming.id });
  }

  cancelAll(message = '文件传输已取消'): void {
    if (this.preparingId && this.preparingAbortController) {
      this.preparingAbortController.abort();
      this.callbacks.onTransfer(this.preparingId, 'send', 'cancelled', message);
    }
    this.cancelOutgoing(message);
    const incoming = this.incoming;
    this.incoming = null;
    if (incoming) this.callbacks.onTransfer(incoming.id, 'receive', 'cancelled', message);
  }

  private sendControlSafely(message: Record<string, unknown>): void {
    try { this.callbacks.sendControl(message); }
    catch (error) {
      this.callbacks.onError(error instanceof Error ? error : new Error(String(error)));
    }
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
    if (typeof id !== 'string' || id.length === 0 || id.length > 64
      || typeof name !== 'string' || name.length === 0 || name.length > 255
      || typeof mimeType !== 'string' || mimeType.length > 128
      || typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 || size > this.maxFileSize
      || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)
      || version !== MINI_APP_FILE_PROTOCOL_VERSION || chunkSize !== MINI_APP_FILE_CHUNK_SIZE) {
      throw new Error('收到不支持或无效的文件传输请求');
    }
    const completedDigest = this.completed.get(id);
    if (completedDigest) {
      if (completedDigest !== sha256) throw new Error('已完成文件的校验信息不一致');
      this.sendControlSafely({ type: 'file-complete', id, sha256 });
      return;
    }
    if (this.incoming?.id === id) {
      if (this.incoming.size !== size || this.incoming.sha256 !== sha256) throw new Error('续传文件信息不一致');
      this.incoming.pendingChunk = null;
    } else {
      if (this.incoming) throw new Error('当前已有文件正在接收');
      this.incoming = {
        id, name: this.safeFileName(name), mimeType, size, sha256,
        chunks: new Map(), pendingChunk: null, finalizing: false, lastProgressAt: 0,
      };
      this.callbacks.onTransfer(id, 'receive', 'started');
    }
    const receivedOffset = getContiguousReceivedOffset(this.incoming.chunks, this.incoming.size);
    this.sendControlSafely({ type: 'file-ack', id, receivedOffset });
  }

  private handleAck(id: string, value: unknown): void {
    const transfer = this.outgoing;
    if (!transfer || transfer.id !== id || typeof value !== 'number'
      || !Number.isSafeInteger(value) || value < transfer.acknowledgedOffset
      || value > transfer.highestSentOffset || value > transfer.blob.size
      || (value !== transfer.blob.size && value % MINI_APP_FILE_CHUNK_SIZE !== 0)) return;
    transfer.acknowledgedOffset = value;
    transfer.nextOffset = Math.max(transfer.nextOffset, value);
    for (const resolve of this.ackWaiters) resolve();
    this.callbacks.onProgress(id, 'send', value, transfer.blob.size);
  }

  private async finishIncoming(id: string, expectedDigest: unknown): Promise<void> {
    const incoming = this.incoming;
    if (!incoming || incoming.id !== id || incoming.finalizing) return;
    const receivedOffset = getContiguousReceivedOffset(incoming.chunks, incoming.size);
    if (expectedDigest !== incoming.sha256) {
      this.incoming = null;
      this.callbacks.onTransfer(id, 'receive', 'cancelled', '文件校验信息不一致');
      this.sendControlSafely({ type: 'file-cancel', id });
      return;
    }
    if (receivedOffset !== incoming.size) {
      this.sendControlSafely({ type: 'file-ack', id, receivedOffset });
      return;
    }
    incoming.finalizing = true;
    let digest: string;
    try { digest = await calculateChunksSha256(incoming.chunks, incoming.size, incoming.mimeType); }
    catch (error) { incoming.finalizing = false; throw error; }
    if (this.incoming !== incoming) return;
    if (digest !== incoming.sha256) {
      this.incoming = null;
      this.callbacks.onTransfer(id, 'receive', 'cancelled', '文件 SHA-256 校验失败');
      this.sendControlSafely({ type: 'file-cancel', id });
      return;
    }
    const blob = new Blob(Array.from(incoming.chunks.entries()).sort((a, b) => a[0] - b[0]).map(([, chunk]) => chunk), {
      type: incoming.mimeType,
    });
    this.incoming = null;
    this.completed.set(id, digest);
    if (this.completed.size > 8) this.completed.delete(this.completed.keys().next().value as string);
    this.callbacks.onProgress(id, 'receive', incoming.size, incoming.size);
    this.callbacks.onTransfer(id, 'receive', 'completed');
    this.callbacks.onFile({ id, name: incoming.name, mimeType: incoming.mimeType, size: incoming.size, blob });
    this.sendControlSafely({ type: 'file-complete', id, sha256: digest });
  }

  private waitUntilResumed(transfer: OutgoingTransfer): Promise<void> {
    if (!transfer.paused) return Promise.resolve();
    if (transfer.abortController.signal.aborted) return Promise.reject(new Error('文件传输已取消'));
    return new Promise((resolve, reject) => {
      const signal = transfer.abortController.signal;
      const cleanup = (): void => {
        signal.removeEventListener('abort', onAbort);
        this.pauseWaiters.delete(onResume);
      };
      const onResume = (): void => { cleanup(); resolve(); };
      const onAbort = (): void => { cleanup(); reject(new Error('文件传输已取消')); };
      this.pauseWaiters.add(onResume);
      signal.addEventListener('abort', onAbort, { once: true });
      if (!transfer.paused) onResume();
      else if (signal.aborted) onAbort();
    });
  }

  private waitForAck(transfer: OutgoingTransfer, target: number, epoch: number): Promise<'ack' | 'reconnect'> {
    if (transfer.acknowledgedOffset >= target) return Promise.resolve('ack');
    if (this.connectionEpoch !== epoch) return Promise.resolve('reconnect');
    if (transfer.abortController.signal.aborted) return Promise.reject(new Error('文件传输已取消'));
    return new Promise((resolve, reject) => {
      const signal = transfer.abortController.signal;
      const cleanup = (): void => {
        signal.removeEventListener('abort', onAbort);
        this.ackWaiters.delete(onAck);
      };
      const onAbort = (): void => {
        cleanup();
        reject(new Error('文件传输已取消'));
      };
      const onAck = (): void => {
        if (transfer.acknowledgedOffset >= target) {
          cleanup();
          resolve('ack');
        } else if (this.connectionEpoch !== epoch) {
          cleanup();
          resolve('reconnect');
        }
      };
      this.ackWaiters.add(onAck);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
      else onAck();
    });
  }

  private waitBeforeCompletionRetry(transfer: OutgoingTransfer): Promise<void> {
    return new Promise((resolve, reject) => {
      const signal = transfer.abortController.signal;
      let timer: ReturnType<typeof setTimeout>;
      const cleanup = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      };
      const onAbort = (): void => {
        cleanup();
        reject(new Error('文件传输已取消'));
      };
      timer = setTimeout(() => {
        cleanup();
        resolve();
      }, 3_000);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
  }

  private cancelOutgoing(message: string): void {
    const transfer = this.outgoing;
    if (!transfer) return;
    transfer.cancelled = true;
    transfer.cancelMessage = message;
    transfer.abortController.abort();
    for (const resolve of this.pauseWaiters) resolve();
    this.pauseWaiters.clear();
    this.outgoing = null;
  }

  private safeFileName(name: string): string {
    const value = name.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120);
    if (!value || value === '.' || value === '..') throw new Error('文件名无效');
    return value;
  }
}
