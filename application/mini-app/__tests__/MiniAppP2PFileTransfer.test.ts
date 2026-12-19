import { describe, expect, it } from 'vitest';
import {
  calculateBlobSha256,
  calculateChunksSha256,
  getContiguousReceivedOffset,
  isMiniAppFileProtocolMessage,
  MINI_APP_FILE_CHUNK_SIZE,
} from '../MiniAppP2PFileTransfer';

describe('MiniAppP2PFileTransfer protocol', () => {
  it('validates versioned file start and transfer control messages', () => {
    const digest = 'a'.repeat(64);
    expect(isMiniAppFileProtocolMessage({
      type: 'file-start', version: 2, id: 'transfer-1', name: 'file.bin',
      mimeType: 'application/octet-stream', size: 10, chunkSize: MINI_APP_FILE_CHUNK_SIZE, sha256: digest,
    })).toBe(true);
    expect(isMiniAppFileProtocolMessage({
      type: 'file-ack', id: 'transfer-1', receivedOffset: 10,
    })).toBe(true);
    expect(isMiniAppFileProtocolMessage({
      type: 'file-resume', id: 'transfer-1', receivedOffset: -1,
    })).toBe(false);
    expect(isMiniAppFileProtocolMessage({
      type: 'file-start', version: 1, id: 'transfer-1', name: 'file.bin',
      mimeType: 'application/octet-stream', size: 10, chunkSize: MINI_APP_FILE_CHUNK_SIZE, sha256: digest,
    })).toBe(false);
    expect(isMiniAppFileProtocolMessage({ type: 'file-end', id: 'transfer-1', sha256: 'bad' })).toBe(false);
  });

  it('calculates only the contiguous prefix when chunks arrive out of order', () => {
    const chunks = new Map<number, ArrayBuffer>([
      [0, new ArrayBuffer(MINI_APP_FILE_CHUNK_SIZE)],
      [MINI_APP_FILE_CHUNK_SIZE * 2, new ArrayBuffer(3)],
    ]);
    expect(getContiguousReceivedOffset(chunks, MINI_APP_FILE_CHUNK_SIZE * 2 + 3)).toBe(MINI_APP_FILE_CHUNK_SIZE);
    chunks.set(MINI_APP_FILE_CHUNK_SIZE, new ArrayBuffer(MINI_APP_FILE_CHUNK_SIZE));
    expect(getContiguousReceivedOffset(chunks, MINI_APP_FILE_CHUNK_SIZE * 2 + 3)).toBe(MINI_APP_FILE_CHUNK_SIZE * 2 + 3);
  });

  it('calculates the same SHA-256 from a Blob and its received chunks', async () => {
    const blob = new Blob(['hello world']);
    const chunks = new Map<number, ArrayBuffer>([[0, await blob.arrayBuffer()]]);
    expect(await calculateChunksSha256(chunks, blob.size)).toBe(await calculateBlobSha256(blob));
    expect(await calculateBlobSha256(blob)).toBe('b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9');
  });
});
