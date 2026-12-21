import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MiniAppAudioController } from '../MiniAppAudioController';

const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
const controllers: MiniAppAudioController[] = [];

class FakeMediaRecorder extends EventTarget {
  state: RecordingState = 'inactive';
  mimeType = 'audio/webm';
  static isTypeSupported(): boolean { return true; }
  constructor(_stream: MediaStream, _options?: MediaRecorderOptions) { super(); }
  start(): void { this.state = 'recording'; }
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
    expect(getUserMedia).not.toHaveBeenCalled();
    document.querySelector<HTMLElement>('[aria-label="麦克风权限确认"] button:last-child')?.click();
    await starting;
    expect(getUserMedia).toHaveBeenCalledOnce();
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
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const playing = appA.play(saved.id);
    await vi.waitFor(() => expect(playSpy).toHaveBeenCalledOnce());
    const player = document.querySelector<HTMLAudioElement>('[aria-label="录音播放"] audio')!;
    Object.defineProperty(player, 'currentTime', { configurable: true, writable: true, value: 15 });
    player.dispatchEvent(new Event('timeupdate'));
    const progress = document.querySelector<HTMLElement>('[aria-label="录音播放进度"]')!;
    expect(progress.getAttribute('aria-valuenow')).toBe('15');
    expect(progress.getAttribute('aria-valuemax')).toBe('60');
    expect(document.querySelector('[aria-label="录音播放"]')?.textContent).toContain('1:00');
    expect(document.querySelector<HTMLButtonElement>('[aria-label="播放录音"]')?.style.padding).toBe('0px');
    expect(document.querySelectorAll('[aria-label="录音播放"] [role="slider"]')).toHaveLength(1);
    expect(document.querySelectorAll('[aria-label="录音播放"] input[type="range"]')).toHaveLength(0);
    expect(player.controls).toBe(false);
    const playButton = document.querySelector<HTMLButtonElement>('[aria-label="播放录音"]');
    expect(playButton?.querySelector('svg')).not.toBeNull();
    expect(progress.style.transform).toBe('translateY(10px)');
    const closeButton = document.querySelector<HTMLButtonElement>('[aria-label="录音播放"] button:last-child');
    expect(closeButton?.style.color).toBe('rgb(51, 65, 85)');
    expect(document.querySelector('[aria-label="录音播放"]')?.textContent).toContain('0:15');
    expect(document.querySelector('[aria-label="录音播放"]')?.textContent).toContain('1:00');
    player.dispatchEvent(new Event('ended'));
    await playing;

    await appA.delete(saved.id);
    await appA.delete(imported.id);
    expect(await appA.list()).toHaveLength(0);
    appA.dispose();
    appB.dispose();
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
    const permissionPanel = document.querySelector<HTMLElement>('[aria-label="麦克风权限确认"]');
    expect(permissionPanel).not.toBeNull();
    const permissionButtons = permissionPanel!.querySelectorAll('button');
    expect(permissionButtons).toHaveLength(2);
    permissionButtons[1]!.click();
    await starting;
    await controller.record.cancel();
    expect(await controller.list()).toHaveLength(0);
    controller.dispose();
  });
});
