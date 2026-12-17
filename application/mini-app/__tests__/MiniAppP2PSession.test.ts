import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MiniAppP2PSession } from '../MiniAppP2PSession';

const mocks = vi.hoisted(() => ({
  signaling: [] as Array<{
    callbacks: Record<string, (value?: any) => void>;
    sent: unknown[];
    setCallbacks: (callbacks: Record<string, (value?: any) => void>) => void;
    connect: () => Promise<void>;
    send: (message: unknown) => boolean;
    disconnect: () => void;
  }>,
  peers: [] as Array<{
    callbacks: Record<string, (value?: any) => void>;
    sent: Array<string | ArrayBuffer | Blob>;
    setCallbacks: (callbacks: Record<string, (value?: any) => void>) => void;
    createOffer: () => Promise<RTCSessionDescriptionInit>;
    handleOffer: () => Promise<RTCSessionDescriptionInit>;
    handleAnswer: () => Promise<void>;
    addIceCandidate: () => Promise<void>;
    addIceServers: () => void;
    sendRaw: (value: string | ArrayBuffer | Blob) => void;
    close: () => void;
    bufferedAmount: number;
    onBufferedAmountLow: (callback: () => void) => void;
    clearBufferedAmountLow: () => void;
  }>,
}));

vi.mock('../../../services/play/hh/SignalingClient', () => ({
  SignalingClient: class {
    callbacks: Record<string, (value?: any) => void> = {};
    sent: unknown[] = [];
    constructor() { mocks.signaling.push(this as any); }
    setCallbacks(value: Record<string, (value?: any) => void>) { this.callbacks = value; }
    async connect() { this.callbacks['onConnect']?.(); }
    send(message: unknown) { this.sent.push(message); return true; }
    disconnect() {}
  },
}));

vi.mock('../../../services/play/hh/PeerConnection', () => ({
  PeerConnection: class {
    callbacks: Record<string, (value?: any) => void> = {};
    sent: Array<string | ArrayBuffer | Blob> = [];
    bufferedAmount = 0;
    constructor() { mocks.peers.push(this as any); }
    setCallbacks(value: Record<string, (value?: any) => void>) { this.callbacks = value; }
    async createOffer() { return { type: 'offer', sdp: 'test-offer' } as RTCSessionDescriptionInit; }
    async handleOffer() { return { type: 'answer', sdp: 'test-answer' } as RTCSessionDescriptionInit; }
    async handleAnswer() {}
    async addIceCandidate() {}
    addIceServers() {}
    sendRaw(value: string | ArrayBuffer | Blob) { this.sent.push(value); }
    close() {}
    onBufferedAmountLow(callback: () => void) { callback(); }
    clearBufferedAmountLow() {}
  },
}));

describe('MiniAppP2PSession', () => {
  beforeEach(() => {
    mocks.signaling.length = 0;
    mocks.peers.length = 0;
  });

  it('creates a host offer and authenticates the joining peer before allowing messages', async () => {
    const session = new MiniAppP2PSession({ role: 'host', roomId: 'ROOM123', secret: 'secret-123' });
    const events: unknown[] = [];
    session.on((event) => events.push(event));
    await session.connect();
    const signaling = mocks.signaling[0]!;
    expect(signaling.sent).toContainEqual({ type: 'create' });

    await signaling.callbacks['onMessage']?.({ type: 'ready' });
    expect(signaling.sent).toContainEqual(expect.objectContaining({ type: 'room-info' }));
    await signaling.callbacks['onMessage']?.({ type: 'join-confirm' });
    await Promise.resolve();
    expect(signaling.sent).toContainEqual(expect.objectContaining({ type: 'offer' }));

    const peer = mocks.peers[0]!;
    peer.callbacks['onOpen']?.();
    peer.callbacks['onRawData']?.(JSON.stringify({ type: 'auth', secret: 'secret-123' }));
    expect(peer.sent).toContain(JSON.stringify({ type: 'auth-ok' }));
    expect(session.connectionState).toBe('connected');

    session.sendMessage('你好');
    expect(peer.sent.some((item) => typeof item === 'string' && JSON.parse(item).text === '你好')).toBe(true);
    expect(events).toContainEqual(expect.objectContaining({ type: 'state', state: 'connected' }));
    session.disconnect();
  });

  it('receives a binary file as a Blob and reports transfer progress', async () => {
    const session = new MiniAppP2PSession({ role: 'host', roomId: 'ROOM123', secret: 'secret-123' });
    const received: unknown[] = [];
    session.on((event) => received.push(event));
    await session.connect();
    const signaling = mocks.signaling[0]!;
    await signaling.callbacks['onMessage']?.({ type: 'ready' });
    await signaling.callbacks['onMessage']?.({ type: 'join-confirm' });
    await Promise.resolve();
    const peer = mocks.peers[0]!;
    peer.callbacks['onOpen']?.();
    peer.callbacks['onRawData']?.(JSON.stringify({ type: 'auth', secret: 'secret-123' }));
    peer.callbacks['onRawData']?.(JSON.stringify({
      type: 'file-start', id: 'file-1', name: 'hello.txt', mimeType: 'text/plain', size: 5,
    }));
    peer.callbacks['onRawData']?.(new TextEncoder().encode('hello').buffer);
    peer.callbacks['onRawData']?.(JSON.stringify({ type: 'file-end', id: 'file-1' }));

    const fileEvent = received.find((event) => (event as { type?: string }).type === 'file') as {
      file: { name: string; blob: Blob };
    } | undefined;
    expect(fileEvent?.file.name).toBe('hello.txt');
    expect(await fileEvent?.file.blob.text()).toBe('hello');
    expect(received).toContainEqual(expect.objectContaining({
      type: 'file-progress', direction: 'receive', transferred: 5, total: 5,
    }));
    session.disconnect();
  });

  it('rejects invalid credentials and oversized outgoing files', async () => {
    expect(() => new MiniAppP2PSession({ role: 'guest', roomId: '', secret: 'secret-123' })).toThrow('房间号无效');
    expect(() => new MiniAppP2PSession({ role: 'guest', roomId: 'ROOM123', secret: 'short' })).toThrow('连接密码长度');
    const session = new MiniAppP2PSession({ role: 'host', roomId: 'ROOM123', secret: 'secret-123', maxFileSize: 4 * 1024 * 1024 });
    await session.connect();
    await expect(session.sendFile(new Blob(['x'.repeat(5 * 1024 * 1024)]), 'large.txt')).rejects.toThrow('超过 4 MB');
    session.disconnect();
  });
});
