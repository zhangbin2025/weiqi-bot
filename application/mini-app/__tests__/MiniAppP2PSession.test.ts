import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MiniAppP2PSession } from '../MiniAppP2PSession';

const mocks = vi.hoisted(() => ({
  autoRoleAck: true,
  connectFailure: false,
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
    createIceRestartOffer: () => Promise<RTCSessionDescriptionInit>;
    connectionState: RTCPeerConnectionState;
    isDataChannelOpen: boolean;
    sendRaw: (value: string | ArrayBuffer | Blob) => void;
    close: () => void;
    bufferedAmount: number;
    onBufferedAmountLow: (callback: () => void) => void;
    waitForBufferedAmountLow: (threshold: number, signal?: AbortSignal) => Promise<void>;
    clearBufferedAmountLow: () => void;
  }>,
}));

vi.mock('../../../services/play/hh/SignalingClient', () => ({
  SignalingClient: class {
    callbacks: Record<string, (value?: any) => void> = {};
    sent: unknown[] = [];
    constructor() { mocks.signaling.push(this as any); }
    setCallbacks(value: Record<string, (value?: any) => void>) { this.callbacks = value; }
    async connect() {
      if (mocks.connectFailure) {
        this.callbacks['onDisconnect']?.();
        throw new Error('WebSocket 连接错误');
      }
      this.callbacks['onConnect']?.();
      if (mocks.autoRoleAck) this.callbacks['onMessage']?.({ type: 'role-accepted' });
    }
    send(message: unknown) { this.sent.push(message); return true; }
    get isConnected() { return true; }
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
    async createIceRestartOffer() { return { type: 'offer', sdp: 'ice-restart-offer' } as RTCSessionDescriptionInit; }
    get connectionState() { return 'connected' as RTCPeerConnectionState; }
    get isDataChannelOpen() { return true; }
    addIceServers() {}
    sendRaw(value: string | ArrayBuffer | Blob) { this.sent.push(value); }
    close() {}
    onBufferedAmountLow(callback: () => void) { callback(); }
    waitForBufferedAmountLow(_threshold: number, signal?: AbortSignal) {
      return new Promise<void>((_resolve, reject) => {
        if (signal?.aborted) { reject(new Error('文件传输已取消')); return; }
        signal?.addEventListener('abort', () => reject(new Error('文件传输已取消')), { once: true });
      });
    }
    clearBufferedAmountLow() {}
  },
}));

describe('MiniAppP2PSession', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  beforeEach(() => {
    mocks.autoRoleAck = true;
    mocks.connectFailure = false;
    mocks.signaling.length = 0;
    mocks.peers.length = 0;
  });

  it('retains the session when the first signaling connection fails', async () => {
    mocks.connectFailure = true;
    const session = new MiniAppP2PSession({ role: 'guest', roomId: 'ROOM123', secret: 'secret-123' });
    await expect(session.connect()).resolves.toBeUndefined();
    const signaling = mocks.signaling[0]!;
    expect(session.connectionState).toBe('reconnecting');
    expect(signaling.sent).not.toContainEqual({ type: 'leave' });

    signaling.callbacks['onConnect']?.(true);
    await signaling.callbacks['onMessage']?.({ type: 'role-accepted' });
    expect(session.connectionState).toBe('signaling');
    session.disconnect();
  });

  it('keeps waiting after role registration timeout and retries until the room accepts it', async () => {
    vi.useFakeTimers();
    mocks.autoRoleAck = false;
    const session = new MiniAppP2PSession({ role: 'host', roomId: 'ROOM123', secret: 'secret-123' });
    const connecting = session.connect();
    const signaling = mocks.signaling[0]!;

    await vi.advanceTimersByTimeAsync(10000);
    await connecting;
    expect(session.connectionState).toBe('reconnecting');
    expect(signaling.sent.filter(message => (message as { type?: string }).type === 'create')).toHaveLength(1);
    expect(signaling.sent).not.toContainEqual({ type: 'leave' });

    await signaling.callbacks['onMessage']?.({
      type: 'create-rejected',
      message: '房间暂时不可用',
    });
    expect(session.connectionState).toBe('reconnecting');
    expect(signaling.sent).not.toContainEqual({ type: 'leave' });

    await vi.advanceTimersByTimeAsync(15000);
    expect(signaling.sent.filter(message => (message as { type?: string }).type === 'create')).toHaveLength(2);

    await signaling.callbacks['onMessage']?.({ type: 'role-accepted' });
    expect(session.connectionState).toBe('signaling');
    session.disconnect();
  });

  it('keeps a guest waiting when the room is not available yet', async () => {
    vi.useFakeTimers();
    mocks.autoRoleAck = false;
    const session = new MiniAppP2PSession({ role: 'guest', roomId: 'ROOM123', secret: 'secret-123' });
    const connecting = session.connect();
    const signaling = mocks.signaling[0]!;

    await signaling.callbacks['onMessage']?.({
      type: 'join-rejected',
      message: '房间尚未创建',
    });
    expect(session.connectionState).toBe('reconnecting');
    expect(signaling.sent).not.toContainEqual({ type: 'leave' });

    await vi.advanceTimersByTimeAsync(10000);
    await connecting;
    await vi.advanceTimersByTimeAsync(15000);
    expect(signaling.sent.filter(message => (message as { type?: string }).type === 'join')).toHaveLength(2);

    await signaling.callbacks['onMessage']?.({ type: 'role-accepted' });
    expect(session.connectionState).toBe('signaling');
    session.disconnect();
  });

  it('rejects connect when the server denies room creation', async () => {
    mocks.autoRoleAck = false;
    const session = new MiniAppP2PSession({ role: 'host', roomId: 'ROOM123', secret: 'secret-123' });
    const connecting = session.connect();
    const signaling = mocks.signaling[0]!;
    await Promise.resolve();
    await signaling.callbacks['onMessage']?.({
      type: 'create-rejected',
      message: '该房间已被其他客户端创建，请改为加入房间。',
    });
    await expect(connecting).rejects.toThrow('该房间已被其他客户端创建');
    expect(session.connectionState).toBe('error');
  });

  it('sends an idempotent leave beacon with the server-issued connection identity', async () => {
    const sendBeacon = vi.fn(() => true);
    vi.stubGlobal('navigator', { sendBeacon });
    const session = new MiniAppP2PSession({ role: 'host', roomId: 'ROOM123', secret: 'secret-123' });
    await session.connect();
    const clientId = (session as unknown as { clientId: string }).clientId;
    await mocks.signaling[0]!.callbacks['onMessage']?.({
      type: 'connected', clientId, connectionId: 'server-connection-id',
    });

    session.disconnect();

    expect(sendBeacon).toHaveBeenCalledWith(
      'https://api.weiqi.lol/rooms/ROOM123/leave',
      JSON.stringify({ clientId, connectionId: 'server-connection-id' }),
    );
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

  it('keeps the existing peer while signaling reconnects and avoids recreating an open channel', async () => {
    const session = new MiniAppP2PSession({ role: 'host', roomId: 'ROOM123', secret: 'secret-123' });
    await session.connect();
    const signaling = mocks.signaling[0]!;
    await signaling.callbacks['onMessage']?.({ type: 'ready' });
    await signaling.callbacks['onMessage']?.({ type: 'join-confirm' });
    const peer = mocks.peers[0]!;
    peer.callbacks['onOpen']?.();
    peer.callbacks['onRawData']?.(JSON.stringify({ type: 'auth', secret: 'secret-123' }));

    signaling.callbacks['onDisconnect']?.();
    expect(session.connectionState).toBe('reconnecting');
    expect(mocks.peers).toHaveLength(1);

    signaling.callbacks['onConnect']?.(true);
    await signaling.callbacks['onMessage']?.({ type: 'ready' });
    await signaling.callbacks['onMessage']?.({ type: 'join-confirm' });
    expect(mocks.peers).toHaveLength(1);
    expect(session.connectionState).toBe('connected');
    session.disconnect();
  });

  it('ignores a delayed disconnected event from a different room member', async () => {
    const session = new MiniAppP2PSession({ role: 'host', roomId: 'ROOM123', secret: 'secret-123' });
    await session.connect();
    const signaling = mocks.signaling[0]!;
    await signaling.callbacks['onMessage']?.({ type: 'ready' });
    await signaling.callbacks['onMessage']?.({ type: 'join-confirm', senderClientId: 'current-guest', senderConnectionId: 'current-connection' });
    const peer = mocks.peers[0]!;
    peer.callbacks['onOpen']?.();
    peer.callbacks['onRawData']?.(JSON.stringify({ type: 'auth', secret: 'secret-123' }));
    expect(session.connectionState).toBe('connected');

    await signaling.callbacks['onMessage']?.({ type: 'disconnected', clientId: 'current-guest', connectionId: 'stale-connection' });
    expect(session.connectionState).toBe('connected');

    const offersBeforeDeparture = signaling.sent.filter((message) => (message as { type?: string }).type === 'offer').length;
    await signaling.callbacks['onMessage']?.({ type: 'disconnected', clientId: 'current-guest', connectionId: 'current-connection' });
    expect(session.connectionState).toBe('reconnecting');
    expect(signaling.sent.filter((message) => (message as { type?: string }).type === 'offer')).toHaveLength(offersBeforeDeparture);
    expect(signaling.sent).not.toContainEqual({ type: 'leave' });
  });

  it('clears the old transfer immediately when the peer explicitly leaves', async () => {
    const session = new MiniAppP2PSession({ role: 'host', roomId: 'ROOM123', secret: 'secret-123' });
    const events: unknown[] = [];
    session.on((event) => events.push(event));
    await session.connect();
    const signaling = mocks.signaling[0]!;
    await signaling.callbacks['onMessage']?.({
      type: 'ready', senderClientId: 'leaving-guest', senderConnectionId: 'leaving-connection',
    });
    await signaling.callbacks['onMessage']?.({
      type: 'join-confirm', senderClientId: 'leaving-guest', senderConnectionId: 'leaving-connection',
    });
    const peer = mocks.peers[0]!;
    peer.callbacks['onOpen']?.();
    peer.callbacks['onRawData']?.(JSON.stringify({ type: 'auth', secret: 'secret-123' }));
    peer.callbacks['onRawData']?.(JSON.stringify({
      type: 'file-start', version: 2, id: 'leaving-file', name: 'leaving.bin',
      mimeType: 'application/octet-stream', size: 5, chunkSize: 16 * 1024,
      sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    }));

    await signaling.callbacks['onMessage']?.({
      type: 'disconnected', clientId: 'leaving-guest', connectionId: 'leaving-connection', intentional: true,
    });

    expect(events).toContainEqual(expect.objectContaining({
      type: 'file-transfer', id: 'leaving-file', direction: 'receive', status: 'cancelled',
      message: '对方已退出，文件传输已结束',
    }));
    session.disconnect();
  });

  it('ends stale file transfers and replaces the peer when a different client joins', async () => {
    const session = new MiniAppP2PSession({ role: 'host', roomId: 'ROOM123', secret: 'secret-123' });
    const events: unknown[] = [];
    session.on((event) => events.push(event));
    await session.connect();
    const signaling = mocks.signaling[0]!;
    await signaling.callbacks['onMessage']?.({
      type: 'ready', senderClientId: 'old-guest-client', senderConnectionId: 'old-guest-connection',
    });
    await signaling.callbacks['onMessage']?.({
      type: 'join-confirm', senderClientId: 'old-guest-client', senderConnectionId: 'old-guest-connection',
    });
    const oldPeer = mocks.peers[0]!;
    oldPeer.callbacks['onOpen']?.();
    oldPeer.callbacks['onRawData']?.(JSON.stringify({ type: 'auth', secret: 'secret-123' }));
    oldPeer.callbacks['onRawData']?.(JSON.stringify({
      type: 'file-start', version: 2, id: 'old-file', name: 'old.bin',
      mimeType: 'application/octet-stream', size: 5, chunkSize: 16 * 1024,
      sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    }));
    expect(events).toContainEqual(expect.objectContaining({
      type: 'file-transfer', id: 'old-file', direction: 'receive', status: 'started',
    }));

    await signaling.callbacks['onMessage']?.({
      type: 'disconnected', clientId: 'old-guest-client', connectionId: 'old-guest-connection',
    });
    await signaling.callbacks['onMessage']?.({
      type: 'ready', senderClientId: 'new-guest-client', senderConnectionId: 'new-guest-connection',
    });

    expect(events).toContainEqual(expect.objectContaining({
      type: 'file-transfer', id: 'old-file', direction: 'receive', status: 'cancelled',
      message: '对方已重新加入，旧文件传输已结束',
    }));
    await signaling.callbacks['onMessage']?.({
      type: 'join-confirm', senderClientId: 'new-guest-client', senderConnectionId: 'new-guest-connection',
    });
    await Promise.resolve();
    expect(mocks.peers).toHaveLength(2);
    expect(signaling.sent.filter((message) => (message as { type?: string }).type === 'offer')).toHaveLength(2);
    session.disconnect();
  });

  it('preserves file transfer state when the same logical peer reconnects', async () => {
    const session = new MiniAppP2PSession({ role: 'host', roomId: 'ROOM123', secret: 'secret-123' });
    const events: unknown[] = [];
    session.on((event) => events.push(event));
    await session.connect();
    const signaling = mocks.signaling[0]!;
    await signaling.callbacks['onMessage']?.({
      type: 'ready', senderClientId: 'same-guest-client', senderConnectionId: 'first-connection',
    });
    await signaling.callbacks['onMessage']?.({
      type: 'join-confirm', senderClientId: 'same-guest-client', senderConnectionId: 'first-connection',
    });
    const peer = mocks.peers[0]!;
    peer.callbacks['onOpen']?.();
    peer.callbacks['onRawData']?.(JSON.stringify({ type: 'auth', secret: 'secret-123' }));
    peer.callbacks['onRawData']?.(JSON.stringify({
      type: 'file-start', version: 2, id: 'resumable-file', name: 'resume.bin',
      mimeType: 'application/octet-stream', size: 5, chunkSize: 16 * 1024,
      sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    }));

    await signaling.callbacks['onMessage']?.({
      type: 'disconnected', clientId: 'same-guest-client', connectionId: 'first-connection',
    });
    await signaling.callbacks['onMessage']?.({
      type: 'ready', senderClientId: 'same-guest-client', senderConnectionId: 'second-connection',
    });

    expect(events).not.toContainEqual(expect.objectContaining({
      type: 'file-transfer', id: 'resumable-file', status: 'cancelled',
    }));
    session.disconnect();
  });

  it('preserves an active receive task when a temporary peer restart is requested', async () => {
    const session = new MiniAppP2PSession({ role: 'host', roomId: 'ROOM123', secret: 'secret-123' });
    const events: unknown[] = [];
    session.on((event) => events.push(event));
    await session.connect();
    const signaling = mocks.signaling[0]!;
    await signaling.callbacks['onMessage']?.({ type: 'ready' });
    await signaling.callbacks['onMessage']?.({ type: 'join-confirm' });
    const peer = mocks.peers[0]!;
    peer.callbacks['onOpen']?.();
    peer.callbacks['onRawData']?.(JSON.stringify({ type: 'auth', secret: 'secret-123' }));
    peer.callbacks['onRawData']?.(JSON.stringify({
      type: 'file-start', version: 2, id: 'temporary-restart-file', name: 'large.bin',
      mimeType: 'application/octet-stream', size: 5, chunkSize: 16 * 1024,
      sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    }));

    await signaling.callbacks['onMessage']?.({
      type: 'restart-request', forceReset: true, preserveTransfers: false,
    });

    expect(events).toContainEqual(expect.objectContaining({
      type: 'file-transfer', id: 'temporary-restart-file', direction: 'receive', status: 'started',
    }));
    expect(events).not.toContainEqual(expect.objectContaining({
      type: 'file-transfer', id: 'temporary-restart-file', status: 'cancelled',
    }));
    session.disconnect();
  });

  it('uses ICE restart before replacing a healthy data channel after ICE failure', async () => {
    const session = new MiniAppP2PSession({ role: 'host', roomId: 'ROOM123', secret: 'secret-123' });
    await session.connect();
    const signaling = mocks.signaling[0]!;
    await signaling.callbacks['onMessage']?.({ type: 'ready' });
    await signaling.callbacks['onMessage']?.({ type: 'join-confirm' });
    const peer = mocks.peers[0]!;
    peer.callbacks['onOpen']?.();
    peer.callbacks['onRawData']?.(JSON.stringify({ type: 'auth', secret: 'secret-123' }));

    peer.callbacks['onConnectionStateChange']?.('failed');
    await Promise.resolve();
    expect(signaling.sent.filter((message) => (message as { iceRestart?: boolean }).iceRestart === true)).toHaveLength(1);
    expect(signaling.sent).toContainEqual(expect.objectContaining({ type: 'offer', iceRestart: true }));
    expect(mocks.peers).toHaveLength(1);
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
    const digest = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
    peer.callbacks['onRawData']?.(JSON.stringify({
      type: 'file-start', version: 2, id: 'file-1', name: 'hello.txt', mimeType: 'text/plain',
      size: 5, chunkSize: 16 * 1024, sha256: digest,
    }));
    peer.callbacks['onRawData']?.(JSON.stringify({ type: 'file-chunk', id: 'file-1', offset: 0, length: 5 }));
    peer.callbacks['onRawData']?.(new TextEncoder().encode('hello').buffer);
    peer.callbacks['onRawData']?.(JSON.stringify({ type: 'file-end', id: 'file-1', sha256: digest }));
    await new Promise((resolve) => setTimeout(resolve, 20));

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

  it('keeps a file transfer pending during a transient ICE disconnect', async () => {
    const session = new MiniAppP2PSession({ role: 'host', roomId: 'ROOM123', secret: 'secret-123' });
    const events: unknown[] = [];
    session.on((event) => events.push(event));
    await session.connect();
    const signaling = mocks.signaling[0]!;
    await signaling.callbacks['onMessage']?.({ type: 'ready' });
    await signaling.callbacks['onMessage']?.({ type: 'join-confirm' });
    const peer = mocks.peers[0]!;
    peer.callbacks['onOpen']?.();
    peer.callbacks['onRawData']?.(JSON.stringify({ type: 'auth', secret: 'secret-123' }));
    peer.bufferedAmount = 128 * 1024;

    const transferId = await session.sendFile(new Blob(['x'.repeat(128 * 1024)]), 'large.bin');
    expect(transferId).toBeTruthy();
    peer.callbacks['onConnectionStateChange']?.('disconnected');
    await Promise.resolve();
    expect(session.connectionState).toBe('reconnecting');
    expect(events).toContainEqual(expect.objectContaining({
      type: 'file-transfer', id: transferId, status: 'started',
    }));
    expect(signaling.sent.some((message) => (message as { iceRestart?: boolean }).iceRestart === true)).toBe(false);

    session.disconnect();
  });

  it('reports malformed file protocol data without closing the chat session', async () => {
    const session = new MiniAppP2PSession({ role: 'host', roomId: 'ROOM123', secret: 'secret-123' });
    const events: unknown[] = [];
    session.on((event) => events.push(event));
    await session.connect();
    const signaling = mocks.signaling[0]!;
    await signaling.callbacks['onMessage']?.({ type: 'ready' });
    await signaling.callbacks['onMessage']?.({ type: 'join-confirm' });
    const peer = mocks.peers[0]!;
    peer.callbacks['onOpen']?.();
    peer.callbacks['onRawData']?.(JSON.stringify({ type: 'auth', secret: 'secret-123' }));

    peer.callbacks['onRawData']?.(JSON.stringify({
      type: 'file-start', version: 999, id: 'bad-file', name: 'bad.bin',
      mimeType: 'application/octet-stream', size: 10, chunkSize: 16 * 1024, sha256: 'invalid',
    }));

    expect(session.connectionState).toBe('connected');
    expect(events).toContainEqual(expect.objectContaining({ type: 'error', message: expect.stringContaining('文件传输失败') }));
    expect(peer.sent).toContain(JSON.stringify({ type: 'auth-ok' }));
    expect(() => session.sendMessage('文件失败后仍可聊天')).not.toThrow();
    expect(peer.sent.some((item) => typeof item === 'string' && JSON.parse(item).text === '文件失败后仍可聊天')).toBe(true);
    session.disconnect();
  });

  it('rejects invalid credentials and oversized outgoing files', async () => {
    expect(() => new MiniAppP2PSession({ role: 'guest', roomId: '', secret: 'secret-123' })).toThrow('房间号无效');
    expect(() => new MiniAppP2PSession({ role: 'guest', roomId: 'ROOM123', secret: 'abc' })).toThrow('连接密码长度');
    const session = new MiniAppP2PSession({ role: 'host', roomId: 'ROOM123', secret: 'secret-123', maxFileSize: 4 * 1024 * 1024 });
    await session.connect();
    await expect(session.sendFile(new Blob(['x'.repeat(5 * 1024 * 1024)]), 'large.txt')).rejects.toThrow('超过 4 MB');
    session.disconnect();
  });
});
