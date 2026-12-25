import type { MiniAppAudioApi, MiniAppAudioRecord } from '../../../../../application/mini-app/MiniAppTypes';
import { downloadMiniAppAudio } from './MiniAppAudioDownload';
import { WebFileExporter } from '../../../../../infrastructure/utils/export/WebFileExporter';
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
  pausedAt: number | null;
  pausedDurationMs: number;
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
  private readonly fileExporter = new WebFileExporter();
  private playbackFinished: (() => void) | null = null;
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
          recorder, stream, chunks: [], startedAt: Date.now(), pausedAt: null, pausedDurationMs: 0, cancelled: false, stopped, finish,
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
    pause: async (): Promise<void> => {
      const active = this.active;
      if (!active || active.recorder.state !== 'recording') throw new Error('当前没有可暂停的录音');
      active.recorder.pause();
      active.pausedAt = Date.now();
    },
    resume: async (): Promise<void> => {
      const active = this.active;
      if (!active || active.recorder.state !== 'paused' || active.pausedAt === null) throw new Error('当前录音未暂停');
      active.pausedDurationMs += Date.now() - active.pausedAt;
      active.pausedAt = null;
      active.recorder.resume();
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
    const { blob: _blob, appId: _appId, ...record } = updated;
    return record;
  }
  async download(id: string): Promise<void> {
    await downloadMiniAppAudio(await this.database(), this.appId, id);
  }

  async exportRecording(id: string): Promise<{ name: string; mimeType: string; data: string }> {
    const file = await getMiniAppAudioTransferFile(this.appId, id);
    const bytes = new Uint8Array(await file.blob.arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
    }
    return { name: file.name, mimeType: file.mimeType, data: btoa(binary) };
  }

  async exportBackup(content: string, filename: string): Promise<void> {
    if (typeof content !== 'string' || content.length > 240_000_000) throw new Error('绘本备份内容无效或过大');
    const result = await this.fileExporter.exportText(content, filename, { mimeType: 'application/json;charset=utf-8' });
    if (!result.success) throw new Error(result.error || '绘本备份导出失败');
  }

  async importRecording(name: string, mimeType: string, data: string): Promise<MiniAppAudioRecord> {
    if (typeof data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length > 180_000_000) {
      throw new Error('录音备份数据无效或过大');
    }
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return saveMiniAppReceivedAudio(this.appId, new Blob([bytes.buffer as ArrayBuffer], { type: mimeType }), name, mimeType);
  }

  getRecordingForTransfer(id: string): Promise<MiniAppAudioTransferFile> {
    return getMiniAppAudioTransferFile(this.appId, id);
  }

  importReceivedFile(blob: Blob, name: string, mimeType: string): Promise<MiniAppAudioRecord> {
    return saveMiniAppReceivedAudio(this.appId, blob, name, mimeType);
  }

  async open(id: string, filename?: string): Promise<void> {
    const db = await this.database();
    const item = await this.request<StoredRecording | undefined>(db.transaction('recordings').objectStore('recordings').get(id));
    if (!item || item.appId !== this.appId) throw new Error('录音不存在');
    this.closePlayer();
    if (this.fileExporter.isNativeEnvironment()) {
      let targetName = filename;
      if (!targetName) {
        const recording = await getMiniAppAudioTransferFile(this.appId, id);
        const saved = await this.fileExporter.exportBlobToDownloads(recording.blob, recording.name);
        if (!saved.success) throw new Error(saved.error || '语音文件保存失败');
        const normalizedPath = (saved.path || recording.name).replace(/\\/g, '/');
        targetName = normalizedPath.slice(normalizedPath.lastIndexOf('/') + 1) || recording.name;
      }
      const result = await this.fileExporter.openDownloadedFile(targetName, item.mimeType);
      if (!result.success) throw new Error(result.error || '无法打开语音文件');
      return;
    }
    await downloadMiniAppAudio(db, this.appId, id);
  }

  async play(id: string): Promise<void> {
    const db = await this.database();
    const item = await this.request<StoredRecording | undefined>(db.transaction('recordings').objectStore('recordings').get(id));
    if (!item || item.appId !== this.appId) throw new Error('录音不存在');
    this.closePlayer();
    const url = URL.createObjectURL(item.blob);
    const audio = new Audio(url);
    audio.preload = 'auto';
    audio.dataset['recordId'] = id;
    this.playerUrl = url;
    this.player = audio;

    return new Promise<void>((resolve, reject) => {
      let started = false;
      let settled = false;
      const settleStart = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (error) reject(error);
        else resolve();
      };
      const cleanup = (error?: Error) => {
        audio.removeEventListener('ended', onEnded);
        audio.removeEventListener('error', onError);
        if (this.player === audio) {
          this.playbackFinished = null;
          this.closePlayer();
        }
        // If playback is stopped before the play() promise settles, do not leave
        // the mini-app bridge request pending indefinitely.
        if (!started) settleStart(error);
      };
      const onEnded = () => cleanup();
      const onError = () => cleanup(new Error('音频播放失败，请尝试打开文件播放'));
      this.playbackFinished = () => cleanup();
      audio.addEventListener('ended', onEnded, { once: true });
      audio.addEventListener('error', onError, { once: true });
      // Resolve once playback has actually started. Waiting for "ended" here
      // blocks the mini-app UI from switching its control to the pause state.
      void audio.play().then(() => {
        started = true;
        settleStart();
      }, error => cleanup(error instanceof Error ? error : new Error('音频播放失败')));
    });
  }
  async pause(): Promise<void> { this.player?.pause(); }
  async resume(): Promise<void> {
    if (!this.player) throw new Error('请先从录音历史中打开播放器');
    try { await this.player.play(); } catch {
      throw new Error('浏览器要求用户手动操作，请在宿主播放器中点击播放按钮');
    }
  }
  async stop(): Promise<void> { this.closePlayer(); }
  dispose(): void {
    this.disposed = true;
    if (this.active) void this.record.cancel();
    this.closePlayer();
    this.db?.close();
    this.db = null;
    this.dbPromise = null;
  }
  private requestMicrophoneStream(): Promise<MediaStream> {
    // Let the browser/OS handle microphone permission directly; do not show
    // an additional host-owned confirmation dialog.
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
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
        mimeType, size: blob.size, durationMs: Math.max(0, createdAt - active.startedAt - active.pausedDurationMs - (active.pausedAt === null ? 0 : createdAt - active.pausedAt)), createdAt,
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
    const finish = this.playbackFinished;
    this.playbackFinished = null;
    const player = this.player;
    this.player = null;
    if (player) {
      player.pause();
      player.removeAttribute('src');
      player.load();
    }
    if (this.playerUrl) URL.revokeObjectURL(this.playerUrl);
    this.playerUrl = null;
    finish?.();
  }
}