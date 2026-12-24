import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MiniAppAudioController } from '../MiniAppAudioController';
import { exportMiniAppAudio, restoreMiniAppAudio } from '../MiniAppAudioStore';

const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
const controllers: MiniAppAudioController[] = [];

class FakeMediaRecorder extends EventTarget {
  static latest: FakeMediaRecorder | null = null;
  state: RecordingState = 'inactive';
  mimeType = 'audio/webm';
  static isTypeSupported(): boolean { return true; }
  constructor(_stream: MediaStream, _options?: MediaRecorderOptions) { super(); FakeMediaRecorder.latest = this; }
  start(): void { this.state = 'recording'; }
  pause(): void { this.state = 'paused'; this.dispatchEvent(new Event('pause')); }
  resume(): void { this.state = 'recording'; this.dispatchEvent(new Event('resume')); }
  stop(): void {
    this.state = 'inactive';
    const data = new Event('dataavailable');
    Object.defineProperty(data, 'data', { value: new Blob(['sample-audio'], { type: this.mimeType }) });
    this.dispatchEvent(data);
    this.dispatchEvent(new Event('stop'));
  }
}

describe('MiniAppAudioController', () => {
  beforeEach(() => {
    // jsdom Blob is not preserved by fake-indexeddb's structured cloning.
    // Use Node's native Blob so persisted recordings retain their binary type.
    vi.stubGlobal('Blob', NodeBlob);
  });

  afterEach(async () => {
    controllers.splice(0).forEach(controller => controller.dispose());
    vi.restoreAllMocks();
    if (originalCreateObjectURL) Object.defineProperty(URL, 'createObjectURL', originalCreateObjectURL);
    else Reflect.deleteProperty(URL, 'createObjectURL');
    vi.unstubAllGlobals();
    if (originalMediaDevices) Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
    await new Promise<void>(resolve => {
      const request = indexedDB.deleteDatabase('weiqi-miniapp-audio');
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    });
  });

  it('records, persists and lists recordings only for the owning mini-app', async () => {
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    const getUserMedia = vi.fn(async () => stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);

    const appA = new MiniAppAudioController('voice-recorder');
    const appB = new MiniAppAudioController('another-app');
    controllers.push(appA, appB);
    const starting = appA.record.start();
    expect(getUserMedia).toHaveBeenCalledOnce();
    await starting;
    const saved = await appA.record.stop();
    const transferFile = await appA.getRecordingForTransfer(saved.id);
    expect(transferFile.blob).toBeInstanceOf(Blob);
    expect(transferFile.name).toMatch(/^voice-\d+-\d+ms\.webm$/);
    expect(transferFile.mimeType).toBe('audio/webm');
    const imported = await appA.importReceivedFile(
      new Blob(['received-audio'], { type: 'audio/webm' }), 'voice-123-1200ms.webm', 'audio/webm',
    );
    expect(imported.mimeType).toBe('audio/webm');
    expect(imported.durationMs).toBe(1200);
    expect((await appA.list()).map(record => record.id)).toContain(imported.id);
    await expect(appB.getRecordingForTransfer(saved.id)).rejects.toThrow('录音不存在');

    expect(saved.mimeType).toBe('audio/webm');
    expect(saved.size).toBeGreaterThan(0);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(await appA.list()).toHaveLength(2);
    expect(await appB.list()).toHaveLength(0);
    const audioBackup = await exportMiniAppAudio('voice-recorder');
    expect(audioBackup).toHaveLength(2);
    await appA.delete(saved.id);
    await restoreMiniAppAudio('voice-recorder', audioBackup);
    expect(await appA.list()).toHaveLength(2);
    expect((await appA.getRecordingForTransfer(saved.id)).blob.size).toBeGreaterThan(0);
    const renamed = await appA.rename(saved.id, '  会议记录  ');
    expect(renamed.name).toBe('会议记录');
    expect((await appA.list()).find(record => record.id === saved.id)?.name).toBe('会议记录');
    await expect(appA.rename(saved.id, '   ')).rejects.toThrow('不能为空');
    await expect(appB.rename(saved.id, '越权改名')).rejects.toThrow('录音不存在');

    const createUrl = vi.fn(() => 'blob:recording-test');
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrl });
    vi.spyOn(window, 'setTimeout').mockReturnValue(0);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe('会议记录.webm');
    });
    await appA.download(saved.id);
    expect(createUrl).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
    await expect(appB.download(saved.id)).rejects.toThrow('录音不存在');

    const dbRequest = indexedDB.open('weiqi-miniapp-audio', 1);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      dbRequest.onsuccess = () => resolve(dbRequest.result);
      dbRequest.onerror = () => reject(dbRequest.error);
    });
    const readTx = db.transaction('recordings', 'readonly');
    const stored = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const request = readTx.objectStore('recordings').get(saved.id);
      request.onsuccess = () => resolve(request.result as Record<string, unknown>);
      request.onerror = () => reject(request.error);
    });
    const writeTx = db.transaction('recordings', 'readwrite');
    writeTx.objectStore('recordings').put({ ...stored, durationMs: 60_000 });
    await new Promise<void>((resolve, reject) => {
      writeTx.oncomplete = () => resolve();
      writeTx.onerror = () => reject(writeTx.error);
    });
    db.close();
    const player = new EventTarget() as HTMLAudioElement;
    Object.assign(player, {
      dataset: {} as DOMStringMap,
      preload: '',
      pause: vi.fn(),
      play: vi.fn().mockResolvedValue(undefined),
      removeAttribute: vi.fn(),
      load: vi.fn(),
    });
    const audioConstructor = vi.fn(function AudioMock(_url: string) { return player; });
    vi.stubGlobal('Audio', audioConstructor);
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const playing = appA.play(saved.id);
    await vi.waitFor(() => expect(player.play).toHaveBeenCalledOnce());
    expect(audioConstructor).toHaveBeenCalledOnce();
    expect(player.preload).toBe('auto');
    expect(player.dataset['recordId']).toBe(saved.id);
    // play() resolves when playback starts, so the mini-app can switch its
    // control to "pause" without waiting for the entire recording to finish.
    await playing;
    await appA.pause();
    expect(player.pause).toHaveBeenCalledOnce();
    await appA.resume();
    expect(player.play).toHaveBeenCalledTimes(2);
    player.dispatchEvent(new Event('ended'));
    expect(player.pause).toHaveBeenCalledTimes(2);
    expect(player.removeAttribute).toHaveBeenCalledWith('src');
    expect(player.load).toHaveBeenCalledOnce();
    expect(revokeUrl).toHaveBeenCalledOnce();

    await appA.delete(saved.id);
    await appA.delete(imported.id);
    expect(await appA.list()).toHaveLength(0);
    appA.dispose();
    appB.dispose();
  });

  it('pauses and resumes a recording without ending it', async () => {
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => stream) },
    });
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);

    const controller = new MiniAppAudioController('picture-book-reading');
    controllers.push(controller);
    await controller.record.start();
    const recorder = FakeMediaRecorder.latest;
    expect(recorder?.state).toBe('recording');

    await controller.record.pause();
    expect(recorder?.state).toBe('paused');
    expect(await controller.list()).toHaveLength(0);

    await controller.record.resume();
    expect(recorder?.state).toBe('recording');
    expect(await controller.list()).toHaveLength(0);

    const saved = await controller.record.stop();
    expect(saved.size).toBeGreaterThan(0);
    expect(await controller.list()).toHaveLength(1);
    expect(track.stop).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it('cancels a recording without adding it to history', async () => {
    const stream = { getTracks: () => [{ stop: vi.fn() }] } as unknown as MediaStream;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => stream) },
    });
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);

    const controller = new MiniAppAudioController('voice-recorder');
    controllers.push(controller);
    const starting = controller.record.start();
    await starting;
    await controller.record.cancel();
    expect(await controller.list()).toHaveLength(0);
    controller.dispose();
  });
});
