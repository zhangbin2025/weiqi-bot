import { describe, expect, it, vi } from 'vitest';
import { MiniAppP2PFileTransferManager } from '../MiniAppP2PFileTransferManager';
import { MINI_APP_FILE_CHUNK_SIZE } from '../MiniAppP2PFileTransfer';

function createReceiver() {
  const controls: Record<string, unknown>[] = [];
  const files: Array<{ name: string; blob: Blob }> = [];
  const transfers: string[] = [];
  const manager = new MiniAppP2PFileTransferManager({
    sendControl: (message) => controls.push(message),
    sendBinary: () => {},
    waitForConnection: async () => {},
    waitForWritable: async () => {},
    onProgress: () => {},
    onTransfer: (_id, _direction, status) => transfers.push(status),
    onFile: (file) => files.push(file),
    onError: (error) => { throw error; },
  }, 50 * 1024 * 1024);
  return { manager, controls, files, transfers };
}

describe('MiniAppP2PFileTransferManager', () => {
  it('acknowledges received chunks, preserves them on repeated start, and verifies the final digest', async () => {
    const { manager, controls, files } = createReceiver();
    const digest = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
    const start = {
      type: 'file-start', version: 2, id: 'transfer-1', name: 'hello.txt',
      mimeType: 'text/plain', size: 5, chunkSize: MINI_APP_FILE_CHUNK_SIZE, sha256: digest,
    };
    manager.handleControl(start);
    expect(controls.at(-1)).toEqual({ type: 'file-ack', id: 'transfer-1', receivedOffset: 0 });

    manager.handleControl({ type: 'file-chunk', id: 'transfer-1', offset: 0, length: 5 });
    await manager.handleBinary(new TextEncoder().encode('hello').buffer);
    expect(controls.at(-1)).toEqual({ type: 'file-ack', id: 'transfer-1', receivedOffset: 5 });

    // 模拟 DataChannel 重建：重复 file-start 只返回现有累计 ACK，不清空已收分片。
    manager.handleControl(start);
    expect(controls.at(-1)).toEqual({ type: 'file-ack', id: 'transfer-1', receivedOffset: 5 });

    manager.handleControl({ type: 'file-end', id: 'transfer-1', sha256: digest });
    await vi.waitFor(() => expect(files).toHaveLength(1));
    expect(files[0]?.name).toBe('hello.txt');
    expect(await files[0]?.blob.text()).toBe('hello');
    expect(controls.at(-1)).toEqual({ type: 'file-complete', id: 'transfer-1', sha256: digest });

    // 完成确认丢失后，发送端重复 file-end，接收端必须幂等地重发完成确认。
    manager.handleControl({ type: 'file-end', id: 'transfer-1', sha256: digest });
    expect(controls.at(-1)).toEqual({ type: 'file-complete', id: 'transfer-1', sha256: digest });
  });

  it('does not append a retransmitted chunk twice when its acknowledgement was lost', async () => {
    const { manager, controls } = createReceiver();
    const digest = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
    manager.handleControl({
      type: 'file-start', version: 2, id: 'transfer-2', name: 'hello.txt',
      mimeType: 'text/plain', size: 5, chunkSize: MINI_APP_FILE_CHUNK_SIZE, sha256: digest,
    });
    for (let i = 0; i < 2; i += 1) {
      manager.handleControl({ type: 'file-chunk', id: 'transfer-2', offset: 0, length: 5 });
      await manager.handleBinary(new TextEncoder().encode('hello').buffer);
    }
    expect(controls.filter((message) => message['type'] === 'file-ack' && message['receivedOffset'] === 5)).toHaveLength(2);
  });

  it('fails only the selected incoming transfer and leaves the manager reusable', async () => {
    const { manager, controls, transfers } = createReceiver();
    const digest = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
    manager.handleControl({
      type: 'file-start', version: 2, id: 'bad-transfer', name: 'bad.txt',
      mimeType: 'text/plain', size: 5, chunkSize: MINI_APP_FILE_CHUNK_SIZE, sha256: digest,
    });
    expect(manager.hasActiveTransfer).toBe(true);

    manager.failTransfer('bad-transfer', '文件分片校验失败');

    expect(manager.hasActiveTransfer).toBe(false);
    expect(transfers).toEqual(['started', 'cancelled']);
    expect(controls.at(-1)).toEqual({ type: 'file-cancel', id: 'bad-transfer' });

    // 同一个 manager 仍可接收后续文件。
    manager.handleControl({
      type: 'file-start', version: 2, id: 'next-transfer', name: 'next.txt',
      mimeType: 'text/plain', size: 5, chunkSize: MINI_APP_FILE_CHUNK_SIZE, sha256: digest,
    });
    expect(manager.hasActiveTransfer).toBe(true);
  });

  it('notifies the receiver UI and acknowledges cancellation even if its incoming buffer is already gone', () => {
    const { manager, controls, transfers } = createReceiver();

    manager.handleControl({ type: 'file-cancel', id: 'already-cleared-transfer' });

    expect(transfers).toEqual(['cancelled']);
    expect(controls).toContainEqual({ type: 'file-cancel-ack', id: 'already-cleared-transfer' });
    expect(manager.hasActiveTransfer).toBe(false);
  });

  it('marks outgoing transfer complete only after the receiver completion acknowledgement', async () => {
    let manager: MiniAppP2PFileTransferManager;
    let pendingOffset = 0;
    let digest = '';
    const controls: string[] = [];
    manager = new MiniAppP2PFileTransferManager({
      sendControl: (message) => {
        controls.push(String(message['type']));
        if (message['type'] === 'file-start') {
          digest = String(message['sha256']);
          manager.handleControl({ type: 'file-ack', id: message['id'], receivedOffset: 0 });
        } else if (message['type'] === 'file-chunk') {
          pendingOffset = Number(message['offset']);
        } else if (message['type'] === 'file-end') {
          manager.handleControl({ type: 'file-complete', id: message['id'], sha256: digest });
        }
      },
      sendBinary: (data) => {
        const offset = pendingOffset + data.byteLength;
        queueMicrotask(() => manager.handleControl({ type: 'file-ack', id: 'transfer-3', receivedOffset: offset }));
      },
      waitForConnection: async () => {},
      waitForWritable: async () => {},
      onProgress: () => {},
      onTransfer: () => {},
      onFile: () => {},
      onError: (error) => { throw error; },
    }, 1024 * 1024);
    manager.notifyConnectionReady();
    await manager.sendFile(new Blob(['hello']), 'hello.txt', 'transfer-3');
    expect(controls).toContain('file-start');
    expect(controls).toContain('file-chunk');
    expect(controls).toContain('file-end');
  });
  it('does not send an empty trailing chunk when the final ACK arrives during writable wait', async () => {
    let manager: MiniAppP2PFileTransferManager;
    let writableWaits = 0;
    let binaryCount = 0;
    let digest = '';
    const chunkLengths: number[] = [];
    manager = new MiniAppP2PFileTransferManager({
      sendControl: (message) => {
        if (message['type'] === 'file-start') {
          digest = String(message['sha256']);
          manager.handleControl({ type: 'file-ack', id: message['id'], receivedOffset: 0 });
        } else if (message['type'] === 'file-chunk') {
          chunkLengths.push(Number(message['length']));
        } else if (message['type'] === 'file-end') {
          manager.handleControl({ type: 'file-complete', id: message['id'], sha256: digest });
        }
      },
      sendBinary: (data) => {
        binaryCount += 1;
        setTimeout(() => manager.handleControl({
          type: 'file-ack', id: 'transfer-final-ack', receivedOffset: data.byteLength,
        }), 10);
      },
      waitForConnection: async () => {},
      waitForWritable: async () => { writableWaits += 1; },
      onProgress: () => {},
      onTransfer: () => {},
      onFile: () => {},
      onError: (error) => { throw error; },
    }, 1024);
    manager.notifyConnectionReady();

    await manager.sendFile(new Blob(['hello']), 'hello.txt', 'transfer-final-ack');

    expect(binaryCount).toBe(1);
    expect(chunkLengths).toEqual([5]);
  });

  it('resumes from the receiver cumulative ACK after a replacement connection', async () => {
    let manager: MiniAppP2PFileTransferManager;
    let binaryCount = 0;
    let startCount = 0;
    let pendingOffset = 0;
    let resuming = false;
    let digest = '';
    manager = new MiniAppP2PFileTransferManager({
      sendControl: (message) => {
        if (message['type'] === 'file-start') {
          startCount += 1;
          digest = String(message['sha256']);
          manager.handleControl({
            type: 'file-ack', id: message['id'],
            receivedOffset: resuming ? 80 * 1024 : 0,
          });
        } else if (message['type'] === 'file-chunk') {
          pendingOffset = Number(message['offset']);
        } else if (message['type'] === 'file-end') {
          manager.handleControl({ type: 'file-complete', id: message['id'], sha256: digest });
        }
      },
      sendBinary: (data) => {
        binaryCount += 1;
        const offset = pendingOffset + data.byteLength;
        if (resuming) {
          queueMicrotask(() => manager.handleControl({ type: 'file-ack', id: 'transfer-resume', receivedOffset: offset }));
        } else {
          // 接收端逐片确认累计偏移；即使连接随后替换，已排队的 ACK 仍可能到达。
          queueMicrotask(() => manager.handleControl({
            type: 'file-ack', id: 'transfer-resume', receivedOffset: offset,
          }));
        }
        if (!resuming && binaryCount === 5) {
          // 在第 5 个分片发送后立即替换连接，避免测试轮询本身引入竞态。
          resuming = true;
          manager.notifyConnectionReady();
        }
      },
      waitForConnection: async () => {},
      waitForWritable: async () => {},
      onProgress: () => {},
      onTransfer: () => {},
      onFile: () => {},
      onError: (error) => { throw error; },
    }, 1024 * 1024);
    manager.notifyConnectionReady();
    const pending = manager.sendFile(new Blob([new Uint8Array(80 * 1024)]), 'large.bin', 'transfer-resume');
    await pending;
    expect(startCount).toBe(2);
    expect(binaryCount).toBe(5);
  });

  it('keeps waiting through a long ACK gap and resumes after the connection returns', async () => {
    vi.useFakeTimers();
    try {
      let manager: MiniAppP2PFileTransferManager;
      let startCount = 0;
      let binaryCount = 0;
      let digest = '';
      manager = new MiniAppP2PFileTransferManager({
        sendControl: (message) => {
          if (message['type'] === 'file-start') {
            startCount += 1;
            digest = String(message['sha256']);
            manager.handleControl({
              type: 'file-ack', id: message['id'], receivedOffset: startCount === 1 ? 0 : 5,
            });
          } else if (message['type'] === 'file-end') {
            manager.handleControl({ type: 'file-complete', id: message['id'], sha256: digest });
          }
        },
        sendBinary: () => { binaryCount += 1; },
        waitForConnection: async () => {},
        waitForWritable: async () => {},
        onProgress: () => {},
        onTransfer: () => {},
        onFile: () => {},
        onError: (error) => { throw error; },
      }, 1024);
      manager.notifyConnectionReady();

      let settled = false;
      const pending = manager.sendFile(new Blob(['hello']), 'hello.txt', 'long-ack-gap')
        .finally(() => { settled = true; });
      await vi.waitFor(() => expect(binaryCount).toBe(1));
      await vi.advanceTimersByTimeAsync(46_000);
      expect(settled).toBe(false);

      manager.notifyConnectionReady();
      await pending;
      expect(startCount).toBe(2);
      expect(binaryCount).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('pauses before sending the next chunk and resumes the same transfer', async () => {
    let manager: MiniAppP2PFileTransferManager;
    let releaseWritable: (() => void) | null = null;
    let markWritableStarted: (() => void) | null = null;
    const writableStarted = new Promise<void>((resolve) => { markWritableStarted = resolve; });
    let binaryCount = 0;
    let digest = '';
    const statuses: string[] = [];
    manager = new MiniAppP2PFileTransferManager({
      sendControl: (message) => {
        if (message['type'] === 'file-start') {
          digest = String(message['sha256']);
          manager.handleControl({ type: 'file-ack', id: message['id'], receivedOffset: 0 });
        } else if (message['type'] === 'file-end') {
          manager.handleControl({ type: 'file-complete', id: message['id'], sha256: digest });
        }
      },
      sendBinary: (data) => {
        binaryCount += 1;
        queueMicrotask(() => manager.handleControl({
          type: 'file-ack', id: 'pause-transfer', receivedOffset: data.byteLength,
        }));
      },
      waitForConnection: async () => {},
      waitForWritable: async () => {
        markWritableStarted?.();
        await new Promise<void>((resolve) => { releaseWritable = resolve; });
      },
      onProgress: () => {},
      onTransfer: (_id, _direction, status) => statuses.push(status),
      onFile: () => {},
      onError: (error) => { throw error; },
    }, 1024);
    manager.notifyConnectionReady();

    const pending = manager.sendFile(new Blob(['hello']), 'hello.txt', 'pause-transfer');
    await writableStarted;
    manager.pause('pause-transfer');
    releaseWritable?.();
    await Promise.resolve();
    expect(binaryCount).toBe(0);
    expect(statuses).toContain('paused');

    manager.resume('pause-transfer');
    await pending;
    expect(binaryCount).toBe(1);
    expect(statuses).toContain('resumed');
    expect(statuses).toContain('completed');
  });

  it('cancels a selected outgoing task without waiting for the writable channel', async () => {
    let manager: MiniAppP2PFileTransferManager;
    let markWritableStarted: (() => void) | null = null;
    const writableStarted = new Promise<void>((resolve) => { markWritableStarted = resolve; });
    const controls: Record<string, unknown>[] = [];
    const statuses: string[] = [];
    manager = new MiniAppP2PFileTransferManager({
      sendControl: (message) => controls.push(message),
      sendBinary: () => {},
      waitForConnection: async () => {},
      waitForWritable: (_signal) => {
        markWritableStarted?.();
        return new Promise<void>((_resolve, reject) => {
          _signal.addEventListener('abort', () => reject(new Error('文件传输已取消')), { once: true });
        });
      },
      onProgress: () => {},
      onTransfer: (_id, _direction, status) => statuses.push(status),
      onFile: () => {},
      onError: (error) => { throw error; },
    }, 1024);
    manager.notifyConnectionReady();

    const pending = manager.sendFile(new Blob(['hello']), 'hello.txt', 'cancel-transfer');
    await writableStarted;
    manager.cancel('cancel-transfer');
    await expect(pending).rejects.toThrow('文件传输已取消');
    expect(controls).toContainEqual({ type: 'file-cancel', id: 'cancel-transfer' });
    expect(statuses).toContain('cancelled');
    expect(manager.hasActiveTransfer).toBe(false);
  });

});
