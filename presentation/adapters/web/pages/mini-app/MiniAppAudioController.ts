import type { MiniAppAudioApi, MiniAppAudioRecord } from '../../../../../application/mini-app/MiniAppTypes';
import { downloadMiniAppAudio } from './MiniAppAudioDownload';
import { getMiniAppAudioTransferFile, saveMiniAppReceivedAudio, type MiniAppAudioTransferFile } from './MiniAppAudioStore';

interface StoredRecording extends MiniAppAudioRecord {
  appId: string;
  blob: Blob;
}

interface ActiveRecording {
  recorder: MediaRecorder;
  stream: MediaStream;
  chunks: Blob[];
  startedAt: number;
  cancelled: boolean;
  stopped: Promise<MiniAppAudioRecord | null>;
  finish: (record: MiniAppAudioRecord | null) => void;
}

/** Host-owned microphone capture, IndexedDB history and a host-controlled audio player. */
export class MiniAppAudioController implements MiniAppAudioApi {
  private active: ActiveRecording | null = null;
  private starting = false;
  private disposed = false;
  private player: HTMLAudioElement | null = null;
  private playerUrl: string | null = null;
  private playerPanel: HTMLElement | null = null;
  private playerProgressTimer: number | null = null;
  private permissionPanel: HTMLElement | null = null;
  private rejectPermission: ((error: Error) => void) | null = null;
  private dbPromise: Promise<IDBDatabase> | null = null;
  private db: IDBDatabase | null = null;

  constructor(private readonly appId: string) {}

  readonly record = {
    start: async (): Promise<{ startedAt: number }> => {
      if (this.disposed) throw new Error('小程序已关闭');
      if (this.active || this.starting) throw new Error('当前已有录音或录音授权请求正在进行');
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        throw new Error('当前环境不支持录音');
      }
      this.starting = true;
      let stream: MediaStream | null = null;
      try {
        stream = await this.requestMicrophoneStream();
        if (this.disposed) throw new Error('小程序已关闭，录音请求已取消');
        const mimeType = this.selectMimeType();
        const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
        let finish!: (record: MiniAppAudioRecord | null) => void;
        const stopped = new Promise<MiniAppAudioRecord | null>(resolve => { finish = resolve; });
        const active: ActiveRecording = {
          recorder, stream, chunks: [], startedAt: Date.now(), cancelled: false, stopped, finish,
        };
        this.active = active;
        recorder.addEventListener('dataavailable', event => {
          if (event.data.size) active.chunks.push(event.data);
        });
        recorder.addEventListener('stop', () => {
          void this.finishRecording(active);
        }, { once: true });
        recorder.addEventListener('error', () => {
          active.cancelled = true;
          this.stopTracks(active);
          active.finish(null);
          if (this.active === active) this.active = null;
        }, { once: true });
        recorder.start(1000);
        return { startedAt: active.startedAt };
      } catch (error) {
        stream?.getTracks().forEach(track => track.stop());
        if (this.active?.stream === stream) this.active = null;
        throw error;
      } finally {
        this.starting = false;
      }
    },
    stop: async (): Promise<MiniAppAudioRecord> => {
      const active = this.active;
      if (!active) throw new Error('当前没有正在进行的录音');
      if (active.recorder.state !== 'inactive') active.recorder.stop();
      const record = await active.stopped;
      if (!record) throw new Error('录音未能保存');
      return record;
    },
    cancel: async (): Promise<void> => {
      const active = this.active;
      if (!active) return;
      active.cancelled = true;
      if (active.recorder.state !== 'inactive') active.recorder.stop();
      else {
        this.stopTracks(active);
        active.finish(null);
      }
      await active.stopped;
    },
  };

  async list(): Promise<MiniAppAudioRecord[]> {
    const db = await this.database();
    const records = await this.request<StoredRecording[]>(db.transaction('recordings').objectStore('recordings')
      .index('appId').getAll(this.appId));
    return records.sort((a, b) => b.createdAt - a.createdAt).map(({ blob: _blob, appId: _appId, ...item }) => item);
  }

  async delete(id: string): Promise<void> {
    const db = await this.database();
    const tx = db.transaction('recordings', 'readwrite');
    const store = tx.objectStore('recordings');
    const item = await this.request<StoredRecording | undefined>(store.get(id));
    if (item?.appId === this.appId) store.delete(id);
    await this.transactionDone(tx);
    if (this.player?.dataset['recordId'] === id) this.closePlayer();
  }

  async rename(id: string, name: string): Promise<MiniAppAudioRecord> {
    const normalized = typeof name === 'string' ? name.trim() : '';
    if (!normalized || normalized.length > 100) throw new Error('录音名称不能为空且不能超过 100 个字符');
    const tx = (await this.database()).transaction('recordings', 'readwrite');
    const store = tx.objectStore('recordings');
    const item = await this.request<StoredRecording | undefined>(store.get(id));
    if (!item || item.appId !== this.appId) throw new Error('录音不存在');
    const updated = { ...item, name: normalized };
    store.put(updated);
    await this.transactionDone(tx);
    const heading = this.playerPanel?.querySelector<HTMLElement>('[data-role="player-title"]');
    if (this.player?.dataset['recordId'] === id && heading) heading.textContent = normalized;
    const { blob: _blob, appId: _appId, ...record } = updated;
    return record;
  }
  async download(id: string): Promise<void> {
    await downloadMiniAppAudio(await this.database(), this.appId, id);
  }

  getRecordingForTransfer(id: string): Promise<MiniAppAudioTransferFile> {
    return getMiniAppAudioTransferFile(this.appId, id);
  }

  importReceivedFile(blob: Blob, name: string, mimeType: string): Promise<MiniAppAudioRecord> {
    return saveMiniAppReceivedAudio(this.appId, blob, name, mimeType);
  }

  async play(id: string): Promise<void> {
    const db = await this.database();
    const item = await this.request<StoredRecording | undefined>(db.transaction('recordings').objectStore('recordings').get(id));
    if (!item || item.appId !== this.appId) throw new Error('录音不存在');
    this.closePlayer();
    this.playerUrl = URL.createObjectURL(item.blob);
    const panel = document.createElement('section');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '录音播放');
    Object.assign(panel.style, {
      position: 'fixed', zIndex: '2147483000', left: '12px', right: '12px', bottom: '12px',
      maxWidth: '560px', margin: '0 auto', padding: '16px', borderRadius: '14px',
      background: '#fff', color: '#263445', boxShadow: '0 8px 36px #0004',
      font: '14px system-ui, sans-serif',
    });
    const heading = document.createElement('div');
    heading.textContent = item.name;
    heading.dataset['role'] = 'player-title';
    heading.style.cssText = 'font-weight:600;margin-bottom:10px';
    const audio = document.createElement('audio');
    audio.controls = false;
    audio.preload = 'auto';
    audio.src = this.playerUrl;
    audio.dataset['recordId'] = id;
    audio.style.display = 'none';

    // Draw the timeline ourselves: native range controls differ significantly across Web and GeckoView.
    const controls = document.createElement('div');
    controls.style.cssText = 'display:grid;grid-template-columns:42px minmax(0,1fr);align-items:center;gap:12px;margin-top:14px';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.setAttribute('aria-label', '播放录音');
    toggle.style.cssText = 'display:grid;place-items:center;box-sizing:border-box;width:42px;height:42px;padding:0;line-height:0;border:0;border-radius:50%;background:#1769e0;color:#fff;cursor:pointer;box-shadow:0 2px 8px #1769e044';
    const playIcon = '<svg viewBox="0 0 24 24" width="19" height="19" style="display:block;transform:translateX(-1px)" aria-hidden="true"><path fill="currentColor" d="M8 5.8c0-.8.9-1.3 1.6-.9l9.1 5.4a1 1 0 0 1 0 1.7l-9.1 5.4c-.7.4-1.6-.1-1.6-.9z"/></svg>';
    const pauseIcon = '<svg viewBox="0 0 24 24" width="19" height="19" style="display:block" aria-hidden="true"><path fill="currentColor" d="M7 5.5A1.5 1.5 0 0 1 8.5 4h1A1.5 1.5 0 0 1 11 5.5v13A1.5 1.5 0 0 1 9.5 20h-1A1.5 1.5 0 0 1 7 18.5zm6 0A1.5 1.5 0 0 1 14.5 4h1A1.5 1.5 0 0 1 17 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-1a1.5 1.5 0 0 1-1.5-1.5z"/></svg>';
    toggle.innerHTML = playIcon;
    const timeline = document.createElement('div');
    timeline.style.cssText = 'min-width:0;display:grid;gap:9px;padding:4px 0';
    const track = document.createElement('div');
    track.setAttribute('role', 'slider');
    track.setAttribute('tabindex', '0');
    track.setAttribute('aria-label', '录音播放进度');
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', '0');
    track.setAttribute('aria-valuenow', '0');
    track.style.cssText = 'position:relative;height:22px;display:flex;align-items:center;cursor:pointer;touch-action:pan-y;outline:none;transform:translateY(10px)';
    const rail = document.createElement('div');
    rail.style.cssText = 'position:absolute;left:0;right:0;height:5px;border-radius:99px;background:#e4eaf2;overflow:hidden';
    const fill = document.createElement('div');
    fill.style.cssText = 'width:0;height:100%;border-radius:99px;background:linear-gradient(90deg,#2878ed,#54a2ff)';
    rail.append(fill);
    const thumb = document.createElement('div');
    thumb.style.cssText = 'position:absolute;left:0;top:50%;width:13px;height:13px;border:2px solid #fff;border-radius:50%;background:#1769e0;box-shadow:0 1px 5px #16365a55;transform:translate(-50%,-50%);pointer-events:none';
    track.append(rail, thumb);
    const timeRow = document.createElement('div');
    timeRow.style.cssText = 'display:flex;justify-content:space-between;gap:8px;color:#78869a;font:500 11px ui-monospace,monospace;font-variant-numeric:tabular-nums';
    const elapsed = document.createElement('span');
    const duration = document.createElement('span');
    elapsed.textContent = '0:00';
    duration.textContent = Math.floor(item.durationMs / 60_000) + ':' + String(Math.floor(item.durationMs / 1000) % 60).padStart(2, '0');
    timeRow.append(elapsed, duration);
    timeline.append(track, timeRow);
    controls.append(toggle, timeline);

    const formatTime = (seconds: number): string => {
      if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
      const value = Math.floor(seconds);
      return Math.floor(value / 60) + ':' + String(value % 60).padStart(2, '0');
    };
    let dragging = false;
    // MediaRecorder WebM blobs may not expose duration until late in playback because
    // their duration metadata is missing. The capture duration is known and persisted.
    const recordedDuration = Math.max(0, item.durationMs / 1000);
    const durationSeconds = () => Number.isFinite(audio.duration) && audio.duration > 0
      ? audio.duration : recordedDuration;
    const updateProgress = () => {
      const total = durationSeconds();
      const current = Number.isFinite(audio.currentTime) ? Math.max(0, audio.currentTime) : 0;
      const ratio = total > 0 ? Math.max(0, Math.min(1, current / total)) : 0;
      if (!dragging) {
        fill.style.width = (ratio * 100) + '%';
        thumb.style.left = (ratio * 100) + '%';
      }
      track.setAttribute('aria-valuemax', String(total));
      track.setAttribute('aria-valuenow', String(current));
      elapsed.textContent = formatTime(current);
      duration.textContent = formatTime(total);
      toggle.innerHTML = audio.paused ? playIcon : pauseIcon;
      toggle.setAttribute('aria-label', audio.paused ? '播放录音' : '暂停录音');
    };
    const seekAt = (clientX: number) => {
      const total = durationSeconds();
      if (!total) return;
      const bounds = track.getBoundingClientRect();
      if (!bounds.width) return;
      const ratio = Math.max(0, Math.min(1, (clientX - bounds.left) / bounds.width));
      const target = ratio * total;
      audio.currentTime = target;
      fill.style.width = (ratio * 100) + '%';
      thumb.style.left = (ratio * 100) + '%';
      elapsed.textContent = formatTime(target);
      track.setAttribute('aria-valuenow', String(target));
    };
    track.addEventListener('pointerdown', event => {
      if (!durationSeconds()) return;
      dragging = true;
      track.setPointerCapture(event.pointerId);
      seekAt(event.clientX);
    });
    track.addEventListener('pointermove', event => {
      if (dragging) seekAt(event.clientX);
    });
    const finishSeeking = (event: PointerEvent) => {
      if (!dragging) return;
      seekAt(event.clientX);
      dragging = false;
      updateProgress();
    };
    track.addEventListener('pointerup', finishSeeking);
    track.addEventListener('pointercancel', () => { dragging = false; updateProgress(); });
    track.addEventListener('keydown', event => {
      const total = durationSeconds();
      if (!total) return;
      const step = event.shiftKey ? 10 : 5;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        const target = event.key === 'Home' ? 0 : event.key === 'End' ? total
          : audio.currentTime + (event.key === 'ArrowRight' ? step : -step);
        audio.currentTime = Math.max(0, Math.min(total, target));
        updateProgress();
      }
    });
    toggle.addEventListener('click', () => {
      if (audio.paused) void audio.play().catch(() => {
        toggle.setAttribute('aria-label', '播放失败，请重试');
      });
      else audio.pause();
    });
    audio.addEventListener('loadedmetadata', updateProgress);
    audio.addEventListener('durationchange', updateProgress);
    audio.addEventListener('timeupdate', updateProgress);
    audio.addEventListener('seeked', updateProgress);
    audio.addEventListener('play', () => {
      if (this.playerProgressTimer !== null) window.clearInterval(this.playerProgressTimer);
      this.playerProgressTimer = window.setInterval(updateProgress, 100);
      updateProgress();
    });
    audio.addEventListener('pause', () => {
      if (this.playerProgressTimer !== null) window.clearInterval(this.playerProgressTimer);
      this.playerProgressTimer = null;
      updateProgress();
    });
    audio.addEventListener('ended', () => {
      if (this.playerProgressTimer !== null) window.clearInterval(this.playerProgressTimer);
      this.playerProgressTimer = null;
      updateProgress();
    });
    updateProgress();

    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '关闭播放器';
    close.style.cssText = 'margin-top:10px;padding:8px 12px;border:0;border-radius:8px;background:#edf1f6;color:#334155;font:600 13px system-ui,sans-serif;cursor:pointer';
    close.addEventListener('click', () => this.closePlayer());
    panel.append(heading, audio, controls, close);
    document.body.append(panel);
    this.player = audio;
    this.playerPanel = panel;
    // Start playback as soon as the host player is mounted. If browser autoplay
    // policy blocks it, keep the visible play button available as a fallback.
    void audio.play().catch(() => {
      toggle.setAttribute('aria-label', '自动播放受限，请点击播放');
    });
  }
  async pause(): Promise<void> { this.player?.pause(); }
  async resume(): Promise<void> {
    if (!this.player) throw new Error('请先从录音历史中打开播放器');
    try { await this.player.play(); } catch {
      throw new Error('浏览器要求用户手动操作，请在宿主播放器中点击播放按钮');
    }
  }
  async stop(): Promise<void> {
    if (this.player) {
      this.player.pause();
      this.player.currentTime = 0;
    }
  }
  dispose(): void {
    this.disposed = true;
    if (this.active) void this.record.cancel();
    this.closePlayer();
    this.closePermissionPanel(new Error('小程序已关闭，录音请求已取消'));
    this.db?.close();
    this.db = null;
    this.dbPromise = null;
  }
  private requestMicrophoneStream(): Promise<MediaStream> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timeout: number | undefined;
      const panel = document.createElement('section');
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-modal', 'true');
      panel.setAttribute('aria-label', '麦克风权限确认');
      Object.assign(panel.style, {
        position: 'fixed', zIndex: '2147483001', inset: '0', display: 'flex',
        alignItems: 'center', justifyContent: 'center', padding: '20px',
        background: '#0006', font: '14px system-ui, sans-serif',
      });
      const card = document.createElement('div');
      Object.assign(card.style, {
        width: '100%', maxWidth: '360px', padding: '20px', borderRadius: '16px',
        background: '#fff', color: '#263445', boxShadow: '0 8px 36px #0004',
      });
      const title = document.createElement('h2');
      title.textContent = '允许使用麦克风？';
      title.style.cssText = 'margin:0 0 10px;font-size:18px';
      const detail = document.createElement('p');
      detail.textContent = '此小程序请求开始录音。录音会先保存在本机；只有在小程序明确发起发送操作后才会传给对方。';
      detail.style.cssText = 'margin:0 0 18px;line-height:1.6;color:#687789';
      const actions = document.createElement('div');
      actions.style.cssText = 'display:flex;justify-content:flex-end;gap:8px';
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.textContent = '取消';
      cancel.style.cssText = 'padding:9px 14px;border:0;border-radius:9px;background:#edf1f6;color:#526174';
      const allow = document.createElement('button');
      allow.type = 'button';
      allow.textContent = '允许并开始录音';
      allow.style.cssText = 'padding:9px 14px;border:0;border-radius:9px;background:#416fb5;color:#fff;font-weight:600';
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (timeout !== undefined) window.clearTimeout(timeout);
        panel.remove();
        if (this.permissionPanel === panel) this.permissionPanel = null;
        this.rejectPermission = null;
        if (error) reject(error);
      };
      timeout = window.setTimeout(() => finish(new Error('麦克风授权超时，请重新发起录音')), 90_000);
      cancel.addEventListener('click', () => finish(new Error('用户取消了录音请求')));
      allow.addEventListener('click', () => {
        panel.remove();
        if (this.permissionPanel === panel) this.permissionPanel = null;
        // Keep the timeout/reject handler alive while the browser or OS permission prompt is open.
        // Call getUserMedia directly from this trusted host-page click handler.
        void navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        }).then(stream => {
          if (settled) {
            stream.getTracks().forEach(track => track.stop());
            return;
          }
          settled = true;
          window.clearTimeout(timeout);
          this.rejectPermission = null;
          resolve(stream);
        }, error => finish(error instanceof Error ? error : new Error('麦克风授权失败')));
      });
      actions.append(cancel, allow);
      card.append(title, detail, actions);
      panel.append(card);
      document.body.append(panel);
      this.permissionPanel = panel;
      this.rejectPermission = error => finish(error);
    });
  }

  private closePermissionPanel(error: Error): void {
    this.rejectPermission?.(error);
    this.rejectPermission = null;
    this.permissionPanel?.remove();
    this.permissionPanel = null;
  }

  private async finishRecording(active: ActiveRecording): Promise<void> {
    this.stopTracks(active);
    if (this.active === active) this.active = null;
    if (active.cancelled) {
      active.finish(null);
      return;
    }
    try {
      const mimeType = active.recorder.mimeType || 'audio/webm';
      const blob = new Blob(active.chunks, { type: mimeType });
      if (!blob.size) throw new Error('录音内容为空');
      const createdAt = Date.now();
      const record: MiniAppAudioRecord = {
        id: this.appId + ':' + createdAt + ':' + Math.random().toString(36).slice(2, 8),
        name: crypto.randomUUID(),
        mimeType, size: blob.size, durationMs: createdAt - active.startedAt, createdAt,
      };
      const db = await this.database();
      const tx = db.transaction('recordings', 'readwrite');
      tx.objectStore('recordings').put({ ...record, appId: this.appId, blob } satisfies StoredRecording);
      await this.transactionDone(tx);
      active.finish(record);
    } catch {
      active.finish(null);
    }
  }
  private stopTracks(active: ActiveRecording): void {
    active.stream.getTracks().forEach(track => track.stop());
  }
  private selectMimeType(): string {
    return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
      .find(type => MediaRecorder.isTypeSupported(type)) || '';
  }
  private database(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    const opening: Promise<IDBDatabase> = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('weiqi-miniapp-audio', 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('recordings')) {
          const store = db.createObjectStore('recordings', { keyPath: 'id' });
          store.createIndex('appId', 'appId', { unique: false });
        }
      };
      request.onsuccess = () => {
        this.db = request.result;
        resolve(request.result);
      };
      request.onerror = () => reject(request.error || new Error('录音历史数据库不可用'));
    }).catch(error => {
      this.dbPromise = null;
      throw error;
    });
    this.dbPromise = opening;
    return opening;
  }
  private request<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('录音数据读取失败'));
    });
  }
  private transactionDone(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('录音数据保存失败'));
      tx.onabort = () => reject(tx.error || new Error('录音数据保存已取消'));
    });
  }
  private closePlayer(): void {
    if (this.playerProgressTimer !== null) window.clearInterval(this.playerProgressTimer);
    this.playerProgressTimer = null;
    this.player?.pause();
    this.player?.removeAttribute('src');
    this.player?.load();
    this.playerPanel?.remove();
    this.player = null;
    this.playerPanel = null;
    if (this.playerUrl) URL.revokeObjectURL(this.playerUrl);
    this.playerUrl = null;
  }
}