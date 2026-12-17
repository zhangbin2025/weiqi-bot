import { afterEach, describe, expect, it, vi } from 'vitest';
import { PeerConnection } from '../PeerConnection';

function createRtcMocks() {
  const channel = {
    readyState: 'open',
    bufferedAmount: 0,
    bufferedAmountLowThreshold: 0,
    binaryType: 'blob',
    onopen: null as (() => void) | null,
    onclose: null as (() => void) | null,
    onerror: null as (() => void) | null,
    onmessage: null as ((event: { data: unknown }) => void) | null,
    onbufferedamountlow: null as (() => void) | null,
    send: vi.fn(),
    close: vi.fn(),
  };
  const connection = {
    connectionState: 'new',
    onicecandidate: null as ((event: { candidate: null }) => void) | null,
    onconnectionstatechange: null as (() => void) | null,
    ondatachannel: null as ((event: { channel: typeof channel }) => void) | null,
    createDataChannel: vi.fn(() => channel),
    createOffer: vi.fn(async () => ({ type: 'offer', sdp: 'offer' })),
    setLocalDescription: vi.fn(async () => {}),
    close: vi.fn(),
  };
  // RTCPeerConnection is invoked with new; an arrow-function mock is not constructible.
  vi.stubGlobal('RTCPeerConnection', vi.fn(function RTCPeerConnectionMock() {
    return connection;
  }));
  return { channel, connection };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PeerConnection raw DataChannel support', () => {
  it('keeps JSON callbacks and additionally exposes raw string and binary frames', async () => {
    const { channel, connection } = createRtcMocks();
    const onData = vi.fn();
    const onRawData = vi.fn();
    const peer = new PeerConnection();
    peer.setCallbacks({ onData, onRawData });
    await peer.createOffer();

    expect(connection.createDataChannel).toHaveBeenCalledWith('game');
    expect(channel.binaryType).toBe('arraybuffer');
    channel.onmessage?.({ data: JSON.stringify({ type: 'heartbeat', version: 1 }) });
    const binary = new Uint8Array([1, 2, 3]).buffer;
    channel.onmessage?.({ data: binary });

    expect(onData).toHaveBeenCalledWith({ type: 'heartbeat', version: 1 });
    expect(onRawData).toHaveBeenNthCalledWith(1, JSON.stringify({ type: 'heartbeat', version: 1 }));
    expect(onRawData).toHaveBeenNthCalledWith(2, binary);
    peer.sendRaw(binary);
    expect(channel.send).toHaveBeenCalledWith(binary);
  });

  it('preserves the legacy parse error callback when raw mode is not enabled', async () => {
    const { channel } = createRtcMocks();
    const onError = vi.fn();
    const peer = new PeerConnection();
    peer.setCallbacks({ onError });
    await peer.createOffer();
    channel.onmessage?.({ data: 'not-json' });
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: '消息解析失败' }));
  });

  it('rejects raw sends when the DataChannel is not open', async () => {
    const { channel } = createRtcMocks();
    channel.readyState = 'connecting';
    const peer = new PeerConnection();
    await peer.createOffer();
    expect(() => peer.sendRaw(new ArrayBuffer(1))).toThrow('P2P 数据通道尚未打开');
  });
});
