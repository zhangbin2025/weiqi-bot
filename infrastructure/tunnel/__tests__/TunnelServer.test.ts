import { describe, expect, it, vi } from 'vitest';
import { TunnelServer } from '../TunnelServer';

describe('TunnelServer signaling', () => {
  it('surfaces a rejected room creation instead of remaining in signaling-ok', async () => {
    const server = new TunnelServer({
      mode: 'server',
      password: 'ROOM123',
      signalingUrl: 'wss://signal.example.test/ws',
    });
    const onStateChange = vi.fn();
    server.onStateChange(onStateChange);

    await (server as any).handleSignalingMessage({
      type: 'create-rejected',
      code: 'ROOM_ALREADY_CREATED',
      message: '该房间已被其他客户端创建，请改为加入房间。',
    });

    expect(server.getState()).toBe('error');
    expect(onStateChange).toHaveBeenCalledWith(
      'error',
      '该房间已被其他客户端创建，请改为加入房间。',
    );
  });
});
