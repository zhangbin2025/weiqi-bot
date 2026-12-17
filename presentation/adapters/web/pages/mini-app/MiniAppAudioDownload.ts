import type { MiniAppAudioRecord } from '../../../../../application/mini-app/MiniAppTypes';

interface StoredAudio extends MiniAppAudioRecord {
  appId: string;
  blob: Blob;
}

/** Export an owned recording through the host page's native download pipeline. */
export async function downloadMiniAppAudio(db: IDBDatabase, appId: string, recordId: string): Promise<void> {
  const request = db.transaction('recordings').objectStore('recordings').get(recordId);
  const item = await new Promise<StoredAudio | undefined>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as StoredAudio | undefined);
    request.onerror = () => reject(request.error ?? new Error('读取录音失败'));
  });
  if (!item || item.appId !== appId) throw new Error('录音不存在');

  const extensionByMime: Record<string, string> = {
    'audio/webm': 'webm',
    'audio/mp4': 'm4a',
    'audio/ogg': 'ogg',
    'audio/wav': 'wav',
    'audio/mpeg': 'mp3',
  };
  const extension = extensionByMime[item.mimeType.split(';')[0]?.trim().toLowerCase() ?? ''] ?? 'audio';
  const safeName = item.name.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 100) || '录音';
  const filename = safeName.toLowerCase().endsWith('.' + extension) ? safeName : safeName + '.' + extension;
  const url = URL.createObjectURL(item.blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
