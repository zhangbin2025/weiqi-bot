import { afterEach, describe, expect, it, vi } from 'vitest';
import { MiniAppP2PController } from '../MiniAppP2PController';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('MiniAppP2PController persistent room state', () => {
  it('uses the host signaling service origin and disables caching/credentials', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({
      roomId: 'a1b2', version: 0, data: null, deleted: false, updatedAt: null,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new MiniAppP2PController();

    await expect(controller.createApi().getRoomState('a1b2')).resolves.toMatchObject({
      roomId: 'a1b2', version: 0, data: null, deleted: false,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.weiqi.lol/rooms/a1b2/state',
      expect.objectContaining({ method: 'GET', cache: 'no-store', credentials: 'omit' }),
    );
    controller.dispose();
  });

  it('writes with an expected version and returns a typed deletion result', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        roomId: 'a1b2', version: 2, data: { group: {} }, deleted: false, updatedAt: '2026-12-18T00:00:00.000Z',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        roomId: 'a1b2', version: 3, deleted: true,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new MiniAppP2PController();
    const api = controller.createApi();

    await expect(api.putRoomState('a1b2', 1, { group: {} })).resolves.toMatchObject({ version: 2 });
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      method: 'PUT',
      body: JSON.stringify({ expectedVersion: 1, data: { group: {} } }),
    });
    await expect(api.deleteRoomState('a1b2', 2)).resolves.toEqual({
      roomId: 'a1b2', version: 3, deleted: true,
    });
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: 'DELETE',
      body: JSON.stringify({ expectedVersion: 2 }),
    });
    controller.dispose();
  });

  it('surfaces optimistic concurrency conflicts and rejects malformed room IDs', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({
      error: 'Version conflict', version: 4,
    }), { status: 409, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new MiniAppP2PController();
    const api = controller.createApi();

    await expect(api.putRoomState('a1b2', 1, { group: {} })).rejects.toThrow('版本');
    await expect(api.getRoomState('ROOM123')).rejects.toThrow('4 位');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    controller.dispose();
  });
});
