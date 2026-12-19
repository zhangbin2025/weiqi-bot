import { describe, expect, it } from 'vitest';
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
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(files).toHaveLength(1);
    expect(files[0]?.name).toBe('hello.txt');
    expect(await files[0]?.blob.text()).toBe('hello');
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
        if (resuming) {
          const offset = pendingOffset + data.byteLength;
          queueMicrotask(() => manager.handleControl({ type: 'file-ack', id: 'transfer-resume', receivedOffset: offset }));
        } else if (binaryCount === 1) {
          queueMicrotask(() => manager.handleControl({
            type: 'file-ack', id: 'transfer-resume', receivedOffset: MINI_APP_FILE_CHUNK_SIZE,
          }));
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
    await new Promise<void>((resolve, reject) => {
      const started = Date.now();
      const check = (): void => {
        if (binaryCount >= 5) resolve();
        else if (Date.now() - started > 2_000) reject(new Error('sender did not fill its ACK window'));
        else setTimeout(check, 0);
      };
      check();
    });
    resuming = true;
    manager.notifyConnectionReady();
    await pending;
    expect(startCount).toBe(2);
    expect(binaryCount).toBe(5);
  });

});
