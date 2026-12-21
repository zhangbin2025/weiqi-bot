import { afterEach, describe, expect, it, vi } from 'vitest';
import { MiniAppP2PController } from '../MiniAppP2PController';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('MiniAppP2PController voice messages', () => {
  it('stores received audio in the app audio library and emits a playable record ID', async () => {
    const audio = {
      importReceivedFile: vi.fn(async () => ({
        id: 'voice-record-2', name: 'voice-123.webm', mimeType: 'audio/webm',
        size: 12, durationMs: 2345, createdAt: 123,
      })),
    };
    const controller = new MiniAppP2PController(audio as never);
    const events: unknown[] = [];
    controller.createApi().onEvent(event => events.push(event));
    const forward = (controller as unknown as {
      forwardEvent(sessionId: string, event: unknown): void;
    }).forwardEvent.bind(controller);
    forward('session-1', {
      type: 'file',
      file: { name: 'voice-123.webm', mimeType: 'audio/webm', size: 12, blob: new Blob(['voice'], { type: 'audio/webm' }) },
    });
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(audio.importReceivedFile).toHaveBeenCalledOnce();
    expect(events[0]).toMatchObject({
      type: 'file', sessionId: 'session-1', audioRecordId: 'voice-record-2', durationMs: 2345, saved: true,
    });
    controller.dispose();
  });

  it('loads an app-owned recording and sends its Blob through the existing file transport', async () => {
    const blob = new Blob(['voice-data'], { type: 'audio/webm' });
    const audio = {
      getRecordingForTransfer: vi.fn(async () => ({
        blob, name: 'voice-123.webm', mimeType: 'audio/webm', durationMs: 1200,
      })),
    };
    const controller = new MiniAppP2PController(audio as never);
    const sendFile = vi.fn(async (_blob: Blob, _name: string) => 'voice-transfer-1');
    const disconnect = vi.fn();
    (controller as unknown as { sessions: Map<string, { sendFile: typeof sendFile; disconnect: typeof disconnect }> }).sessions
      .set('session-1', { sendFile, disconnect });

    await expect(controller.createApi().sendAudio('session-1', 'record-1')).resolves.toBe('voice-transfer-1');
    expect(audio.getRecordingForTransfer).toHaveBeenCalledWith('record-1');
    expect(sendFile).toHaveBeenCalledWith(blob, 'voice-123.webm');
    controller.dispose();
  });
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
