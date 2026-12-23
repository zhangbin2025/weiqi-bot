/** PDF.js 的懒加载入口；主库与 legacy worker 均由 Vite 本地打包，兼容旧版 Chromium。 */
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.mjs?url';

export interface PdfJsPageLike {
  getViewport(options: { scale: number }): { width: number; height: number };
  render(options: { canvasContext: CanvasRenderingContext2D; viewport: { width: number; height: number } }): { promise: Promise<void> };
  getTextContent?(): Promise<{ items: Array<{ str?: string }> }>;
}
export interface PdfJsDocumentLike {
  numPages: number;
  getPage(page: number): Promise<PdfJsPageLike>;
  destroy(): Promise<void>;
}
export interface PdfJsLibrary {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument(options: { data: Uint8Array; isEvalSupported?: boolean }): { promise: Promise<PdfJsDocumentLike> };
}

let libraryPromise: Promise<PdfJsLibrary> | null = null;

/** PDF.js 6 使用 ES2025 的 Promise.try；Electron 30 / Chromium 124 尚未实现。 */
function ensurePromiseTry(): void {
  type PromiseConstructorWithTry = PromiseConstructor & {
    try?: <T, Args extends unknown[]>(
      callback: (...args: Args) => T | PromiseLike<T>,
      ...args: Args
    ) => Promise<Awaited<T>>;
  };
  const promiseConstructor = Promise as PromiseConstructorWithTry;
  if (typeof promiseConstructor.try !== 'function') {
    // Promise.try 同步调用 callback，并原样转发所有参数，再把返回值/异常转换为 Promise。
    // PDF.js 的消息处理器会用 Promise.try(action, data.data) 传递 worker 消息正文；
    // 丢弃第二个参数会让 worker 收到 undefined，继而在 docParams 解构时报错。
    promiseConstructor.try = <T, Args extends unknown[]>(
      callback: (...args: Args) => T | PromiseLike<T>,
      ...args: Args
    ): Promise<Awaited<T>> => {
      try {
        return Promise.resolve(callback(...args));
      } catch (error) {
        return Promise.reject(error);
      }
    };
  }
}

export async function loadPdfJs(): Promise<PdfJsLibrary> {
  // 允许测试注入；生产环境不依赖 window 全局变量或 CDN。
  const injected = (globalThis as typeof globalThis & { pdfjsLib?: PdfJsLibrary }).pdfjsLib;
  if (injected) {
    if (!injected.GlobalWorkerOptions.workerSrc) injected.GlobalWorkerOptions.workerSrc = workerUrl;
    return injected;
  }
  if (!libraryPromise) {
    ensurePromiseTry();
    libraryPromise = import('pdfjs-dist/legacy/build/pdf.mjs').then((module) => {
      const imported = module as unknown as { default?: PdfJsLibrary } & PdfJsLibrary;
      const library = imported.default ?? imported;
      library.GlobalWorkerOptions.workerSrc = workerUrl;
      return library;
    }).catch((error) => {
      libraryPromise = null;
      throw error;
    });
  }
  return libraryPromise;
}
