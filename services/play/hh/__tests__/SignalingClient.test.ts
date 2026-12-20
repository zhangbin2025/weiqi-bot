import { afterEach, describe, expect, it, vi } from 'vitest';
import { SignalingClient } from '../SignalingClient';

class FakeWebSocket {
  static readonly OPEN = 1;
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onclose: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  static instances: FakeWebSocket[] = [];

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send = vi.fn();
  close = vi.fn(() => {
    this.readyState = 3;
    this.onclose?.(new Event('close'));
  });

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  receive(data: string): void {
    this.onmessage?.({ data } as MessageEvent);
  }
}

describe('SignalingClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    FakeWebSocket.instances = [];
  });

  it('includes a stable clientId in the signaling URL', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket);

    const client = new SignalingClient({
      url: 'wss://signal.example.test/ws?token=abc',
      clientId: 'tunnel-host-stable_123',
    });
    const connected = client.connect('ROOM123');
    const socket = FakeWebSocket.instances[0]!;
    const parsed = new URL(socket.url);

    expect(parsed.searchParams.get('room')).toBe('ROOM123');
    expect(parsed.searchParams.get('clientId')).toBe('tunnel-host-stable_123');
    expect(parsed.searchParams.get('token')).toBe('abc');

    socket.open();
    await connected;
    client.disconnect();
  });

  it('marks automatic websocket reconnection so callers can re-register their room role', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeWebSocket);

    const client = new SignalingClient({
      url: 'wss://signal.example.test/ws',
      heartbeatInterval: 60_000,
      reconnectInterval: 3_000,
    });
    const onConnect = vi.fn((isReconnect?: boolean) => {
      if (isReconnect) client.send({ type: 'create' });
    });
    client.setCallbacks({ onConnect });

    const initialConnect = client.connect('ROOM123');
    const first = FakeWebSocket.instances[0]!;
    first.open();
    await initialConnect;
    expect(onConnect).toHaveBeenLastCalledWith(false);

    first.close();
    await vi.advanceTimersByTimeAsync(3_000);
    const reconnected = FakeWebSocket.instances[1]!;
    reconnected.open();

    expect(onConnect).toHaveBeenLastCalledWith(true);
    expect(reconnected.send).toHaveBeenCalledWith(JSON.stringify({ type: 'create' }));
    client.disconnect();
  });

  it('ignores late events from a replaced websocket', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeWebSocket);

    const client = new SignalingClient({
      url: 'wss://signal.example.test/ws',
      heartbeatInterval: 60_000,
      reconnectInterval: 60_000,
    });
    const onDisconnect = vi.fn();
    const onMessage = vi.fn();
    client.setCallbacks({ onDisconnect, onMessage });

    const firstConnect = client.connect('ROOM123');
    const first = FakeWebSocket.instances[0]!;
    first.open();
    await firstConnect;
    const staleClose = first.onclose!;
    const staleMessage = first.onmessage!;

    const secondConnect = client.connect('ROOM123');
    const second = FakeWebSocket.instances[1]!;
    second.open();
    await secondConnect;

    staleClose(new Event('close'));
    staleMessage({ data: JSON.stringify({ type: 'disconnected' }) } as MessageEvent);

    expect(onDisconnect).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();
    expect(client.isConnected).toBe(true);
    client.disconnect();
  });
});
