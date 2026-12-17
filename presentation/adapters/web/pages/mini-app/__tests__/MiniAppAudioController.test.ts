import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MiniAppAudioController } from '../MiniAppAudioController';

const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');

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
  afterEach(async () => {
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
    const starting = appA.record.start();
    expect(getUserMedia).not.toHaveBeenCalled();
    document.querySelector<HTMLElement>('[aria-label="麦克风权限确认"] button:last-child')?.click();
    await starting;
    expect(getUserMedia).toHaveBeenCalledOnce();
    const saved = await appA.record.stop();

    expect(saved.mimeType).toBe('audio/webm');
    expect(saved.size).toBeGreaterThan(0);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(await appA.list()).toHaveLength(1);
    expect(await appB.list()).toHaveLength(0);

    await appA.play(saved.id);
    const player = document.querySelector<HTMLAudioElement>('[aria-label="录音播放"] audio')!;
    Object.defineProperty(player, 'duration', { configurable: true, value: 60 });
    Object.defineProperty(player, 'currentTime', { configurable: true, writable: true, value: 15 });
    player.dispatchEvent(new Event('timeupdate'));
    const progress = document.querySelector<HTMLElement>('[aria-label="录音播放进度"]')!;
    expect(progress.getAttribute('aria-valuenow')).toBe('15');
    expect(progress.getAttribute('aria-valuemax')).toBe('60');
    expect(document.querySelectorAll('[aria-label="录音播放"] [role="slider"]')).toHaveLength(1);
    expect(document.querySelectorAll('[aria-label="录音播放"] input[type="range"]')).toHaveLength(0);
    expect(player.controls).toBe(false);
    const playButton = document.querySelector<HTMLButtonElement>('[aria-label="播放录音"]');
    expect(playButton?.querySelector('svg')).not.toBeNull();
    expect(document.querySelector('[aria-label="录音播放"]')?.textContent).toContain('0:15');
    expect(document.querySelector('[aria-label="录音播放"]')?.textContent).toContain('1:00');

    await appA.delete(saved.id);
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
    const starting = controller.record.start();
    document.querySelector<HTMLElement>('[aria-label="麦克风权限确认"] button:last-child')?.click();
    await starting;
    await controller.record.cancel();
    expect(await controller.list()).toHaveLength(0);
    controller.dispose();
  });
});
