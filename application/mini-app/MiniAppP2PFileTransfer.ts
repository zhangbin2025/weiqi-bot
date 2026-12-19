/**
 * P2P 文件传输 v2 协议定义与纯函数。
 *
 * 传输任务由 transferId 标识，不绑定 PeerConnection。
 * DataChannel 重建后，接收端通过累计 receivedOffset 告知发送端续传位置。
 */
export const MINI_APP_FILE_PROTOCOL_VERSION = 2;
export const MINI_APP_FILE_CHUNK_SIZE = 16 * 1024;
export const MINI_APP_FILE_MAX_CHUNK_SIZE = 16 * 1024;

export interface MiniAppFileStartMessage {
  type: 'file-start';
  version: 2;
  id: string;
  name: string;
  mimeType: string;
  size: number;
  chunkSize: number;
  sha256: string;
}

export interface MiniAppFileChunkMessage {
  type: 'file-chunk';
  id: string;
  offset: number;
  length: number;
}

export interface MiniAppFileAckMessage {
  type: 'file-ack';
  id: string;
  receivedOffset: number;
}

export interface MiniAppFileResumeMessage {
  type: 'file-resume';
  id: string;
  receivedOffset: number;
}

export interface MiniAppFileEndMessage {
  type: 'file-end';
  id: string;
  sha256: string;
}

export interface MiniAppFileCompleteMessage {
  type: 'file-complete';
  id: string;
  sha256: string;
}

export type MiniAppFileProtocolMessage =
  | MiniAppFileStartMessage
  | MiniAppFileChunkMessage
  | MiniAppFileAckMessage
  | MiniAppFileResumeMessage
  | MiniAppFileEndMessage
  | MiniAppFileCompleteMessage
  | { type: 'file-cancel'; id: string };

export function isMiniAppFileProtocolMessage(value: unknown): value is MiniAppFileProtocolMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const message = value as Record<string, unknown>;
  if (typeof message['type'] !== 'string' || typeof message['id'] !== 'string'
    || message['id'].length === 0 || message['id'].length > 64) return false;

  switch (message['type']) {
    case 'file-start':
      return message['version'] === MINI_APP_FILE_PROTOCOL_VERSION
        && typeof message['name'] === 'string'
        && typeof message['mimeType'] === 'string'
        && Number.isSafeInteger(message['size']) && (message['size'] as number) > 0
        && message['chunkSize'] === MINI_APP_FILE_CHUNK_SIZE
        && isSha256(message['sha256']);
    case 'file-chunk':
      return isSafeNonNegativeInteger(message['offset'])
        && Number.isSafeInteger(message['length'])
        && (message['length'] as number) > 0
        && (message['length'] as number) <= MINI_APP_FILE_MAX_CHUNK_SIZE;
    case 'file-ack':
    case 'file-resume':
      return isSafeNonNegativeInteger(message['receivedOffset']);
    case 'file-end':
    case 'file-complete':
      return isSha256(message['sha256']);
    case 'file-cancel':
      return true;
    default:
      return false;
  }
}

/** 返回从文件开头开始、无缺口且长度正确的连续分片字节数。 */
export function getContiguousReceivedOffset(
  chunks: ReadonlyMap<number, ArrayBuffer>,
  fileSize: number,
  chunkSize = MINI_APP_FILE_CHUNK_SIZE,
): number {
  let offset = 0;
  while (offset < fileSize) {
    const chunk = chunks.get(offset);
    if (!chunk) break;
    const expectedLength = Math.min(chunkSize, fileSize - offset);
    if (chunk.byteLength !== expectedLength) break;
    offset += expectedLength;
  }
  return offset;
}

export async function calculateBlobSha256(blob: Blob): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('当前环境不支持 SHA-256 文件校验');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return bytesToHex(new Uint8Array(digest));
}

export async function calculateChunksSha256(
  chunks: ReadonlyMap<number, ArrayBuffer>,
  fileSize: number,
  mimeType = 'application/octet-stream',
): Promise<string> {
  const ordered: ArrayBuffer[] = [];
  let offset = 0;
  while (offset < fileSize) {
    const chunk = chunks.get(offset);
    if (!chunk) throw new Error('文件分片缺失，无法校验');
    const expectedLength = Math.min(MINI_APP_FILE_CHUNK_SIZE, fileSize - offset);
    if (chunk.byteLength !== expectedLength) throw new Error('文件分片长度异常，无法校验');
    ordered.push(chunk);
    offset += expectedLength;
  }
  return calculateBlobSha256(new Blob(ordered, { type: mimeType }));
}

function isSafeNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
