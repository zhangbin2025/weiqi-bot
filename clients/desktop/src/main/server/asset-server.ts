/**
 * 本地静态文件服务器
 * 
 * 完全对齐 Android AssetServer + FileServer + ProxyHandler 实现
 * 
 * 结构：
 * - AssetServer: 路由分发（本类）
 * - 静态文件: 直接在本类处理
 * - 代理: 直接在本类处理
 */

import * as http from 'http';
import * as https from 'https';
import * as tls from 'tls';
import * as path from 'path';
import * as fs from 'fs';
import * as url from 'url';
import { app } from 'electron';
import { randomUUID } from 'crypto';
import { AppConfig } from '../config';
import { VersionManager } from '../version-manager';
import AdmZip from 'adm-zip';

/**
 * MIME 类型映射（对齐 Android MimeTypeHelper）
 */
const MIME_TYPES: Record<string, string> = {
  'html': 'text/html',
  'htm': 'text/html',
  'css': 'text/css',
  'js': 'application/javascript',
  // .mjs 走严格 MIME 校验（ORT wasm 动态 import），不能用 octet-stream 兜底
  'mjs': 'text/javascript',
  'json': 'application/json',
  'png': 'image/png',
  'jpg': 'image/jpeg',
  'jpeg': 'image/jpeg',
  'gif': 'image/gif',
  'svg': 'image/svg+xml',
  'ico': 'image/x-icon',
  'woff': 'font/woff',
  'woff2': 'font/woff2',
  'ttf': 'font/ttf',
  'gz': 'application/gzip',
  'wasm': 'application/wasm',
};

/**
 * /proxy 内部跟随重定向的最大跳数。
 *
 * 依据：Android 端 ProxyHandler 复用的 OkHttpClient（AssetServer.kt 显式
 * followRedirects(true) / followSslRedirects(true)）内置协议层上限
 * RetryAndFollowUpInterceptor.MAX_FOLLOW_UPS = 20（okhttp 4.12.0，本工程 gradle
 * 依赖版本）。两端对齐同一上限；这是协议层的跳数安全上限，非业务阈值。
 */
const PROXY_MAX_REDIRECT_HOPS = 20;

function formatMB(bytes: number): string {
  return (bytes / 1024 / 1024).toFixed(1);
}

/**
 * 核心资源列表（用于检查是否存在）
 */
const CORE_RESOURCES = ['index.html', 'assistant/index.html'];

export class AssetServer {
  private server: http.Server | null = null;
  private cacheDir: string;
  private remoteBase: string;
  private versionManager: VersionManager;

  /**
   * 同一目标文件正在进行的下载（key = 目标文件绝对路径）。
   *
   * 运行时按需回源是「写 <dest>.tmp -> rename 到 <dest>」：两个业务同时首次
   * 请求同一文件会并发写同一个临时文件、互相覆盖字节流，且两次 rename 抢
   * 同一个目标（第二次 renameSync 时源文件已被移走而抛 ENOENT）。这里把同一
   * destFile 的并发请求合并到同一个 Promise —— 即「每个文件一把锁」，只有
   * 第一次真正下载，其余等待它完成后直接读缓存；不同文件仍可并发。
   */
  private readonly downloadFlights = new Map<string, Promise<void>>();

  /**
   * 内置库【库级】下载锁：同一时刻同一库只允许一个全量下载在跑。
   * 多个业务并发首次用到同一库时，其余请求共享同一个 Promise、等待首个下载
   * 完成后直接读本地缓存，不再各自发起一轮下载。不同库各自独立，互不阻塞。
   */
  private readonly libraryFlights = new Map<string, Promise<void>>();

  /**
   * 【全局】整库补齐队列：不同库的后台下载也不并发。
   * 用户 2026-11-17 实测：多库后台异步下载进行中，首次请求定式 quiz 偶发 404，
   * 重新打开（后台已结束）即成功。故所有库共用一条串行链，一次只跑一个。
   */
  private libraryQueue: Promise<void> = Promise.resolve();

  /** 库目录前缀 -> 库名。清单由 devtools/build-assets.mjs 生成，不进 web-resources.zip。 */
  private readonly libraryDirs: ReadonlyArray<{ prefix: string; name: string }> = [
    { prefix: 'shared/assets/data/joseki', name: 'joseki-trie' },
    { prefix: 'shared/assets/data/games/life-and-death', name: 'life-and-death' },
    { prefix: 'shared/assets/data/games/ai-review', name: 'ai-review' },
  ];

  private static readonly LIBRARY_MANIFEST = 'library-files.json';

  // 按需下载回调
  onDemandCallback: {
    onDownloadStart: (filename: string, sizeBytes: number) => void;
    onDownloadProgress: (filename: string, loaded: number, total: number) => void;
    onDownloadComplete: (filename: string) => void;
  } | null = null;

  constructor() {
    this.cacheDir = path.join(app.getPath('userData'), 'web');
    this.remoteBase = AppConfig.remoteBase;
    this.versionManager = new VersionManager();

    if (!fs.existsSync(this.cacheDir)) {
      fs.mkdirSync(this.cacheDir, { recursive: true });
    }
  }

  /**
   * 主路由（对齐 Android AssetServer.serve）
   */
  private handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    const reqUrl = req.url || '/';
    const uri = reqUrl.split('?')[0]; // 去掉 query string
    const method = req.method || 'GET';

    console.log(`[AssetServer] ${method} ${reqUrl}`);
    console.log(`[AssetServer] uri=${uri}, starts with /proxy=${uri.startsWith('/proxy')}`);

    // 处理 ProxyProvider 的错误转换：/proxy../xxx → 重定向到正确的静态文件
    if (uri.startsWith('/proxy../') || uri.startsWith('/proxy./') || uri.startsWith('/proxy/..')) {
      const actualPath = uri.replace(/^\/proxy\.\./, '').replace(/^\/proxy\/\.\./, '').replace(/^\/proxy\//, '');
      console.log(`[AssetServer] Redirect ${uri} -> ${actualPath}`);
      this.serveStatic(actualPath, res);
      return;
    }

    // /proxy 反向代理路由（对齐 Android）
    if (uri === '/proxy' || uri === '/proxy/' || reqUrl.includes('/proxy?') || reqUrl.includes('/proxy/?')) {
      // CORS 预检必须在进入 handleProxy 之前短路（对齐 Android AssetServer.serve()）。
      // 页面里带 Authorization + application/json 的 POST 会先发 OPTIONS；经 Electron
      // onBeforeRequest 重定向后预检落到本 /proxy 路由。若把 OPTIONS 转发给上游，
      // api.tavily.com 一类端点对裸 OPTIONS 直接返回 405 → 浏览器判定预检非 2xx、
      // 真正的 POST 根本发不出去（net::ERR_FAILED）。Android 就在这里先回 200。
      if (method === 'OPTIONS') {
        res.writeHead(200, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': '*',
          'Access-Control-Max-Age': '86400',
        });
        res.end();
        return;
      }
      console.log(`[AssetServer] Routing to handleProxy`);
      this.handleProxy(req, res);
      return;
    }

    // 兼容 ProxyProvider 的 bug
    if (uri.startsWith('/proxy/') && !uri.includes('?')) {
      const actualPath = uri.substring(7);
      console.log(`[AssetServer] Fixing ProxyProvider bug: ${uri} -> ${actualPath}`);
      this.serveStatic(actualPath, res);
      return;
    }

    // CORS 预检请求
    if (method === 'OPTIONS') {
      res.writeHead(200, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Max-Age': '86400',
      });
      res.end();
      return;
    }

    // 静态文件服务
    this.serveStatic(uri, res);
  }

  /**
   * 静态文件服务（对齐 Android FileServer）
   */
  private serveStatic(uri: string, res: http.ServerResponse): void {
    let filePath = uri.startsWith('/') ? uri.substring(1) : uri;

    if (filePath.includes('..')) {
      console.error(`[AssetServer] Invalid path with .. : ${filePath}`);
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Invalid path');
      return;
    }

    console.log(`[AssetServer] serveStatic: uri=${uri}, filePath=${filePath}`);

    if (filePath === '' || filePath === 'index.html') {
      filePath = 'index.html';
    }

    if (filePath.endsWith('/')) {
      filePath += 'index.html';
    }

    if (!path.extname(filePath)) {
      const indexPath = path.join(this.cacheDir, filePath, 'index.html');
      if (fs.existsSync(indexPath)) {
        filePath = filePath + '/index.html';
      }
    }

    const cachedFile = path.join(this.cacheDir, filePath);

    // 只认「非空」缓存：0 字节多半是上次下载中断留下的残 file，
    // 直接 serve 会让前端拿到空 gzip / 空 JSON 而报错。
    if (fs.existsSync(cachedFile) && fs.statSync(cachedFile).size > 0) {
      console.log(`[AssetServer] Cache hit: ${filePath}`);
      this.serveFile(cachedFile, res);
      return;
    }

    console.log(`[AssetServer] Cache miss: ${filePath}, downloading...`);

    // 内置库：整库补齐放【后台】串行跑，绝不阻塞/连累当前请求。
    // 原实现等整库下完才服务本文件，94 个文件里任一失败都会把本请求误判成 404。
    // 现在先立即服务触发请求的这个文件，后台补齐失败只记日志。
    const lib = this.matchLibrary(filePath);
    if (lib && !this.libraryFlights.has(lib.name)) {
      this.ensureLibrary(lib.prefix, lib.name).catch((err) => {
        console.error(`[AssetServer] Library background ensure failed (${lib.name}):`, err);
      });
    }

    this.downloadAndServe(filePath, res);
  }

  /**
   * 提供静态文件
   */
  private serveFile(filePath: string, res: http.ServerResponse): void {
    const mimeType = this.getMimeType(filePath);
    
    res.writeHead(200, {
      'Content-Type': mimeType,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Access-Control-Allow-Origin': '*',
    });

    const stream = fs.createReadStream(filePath);
    stream.pipe(res);
    stream.on('error', (err) => {
      console.error(`[AssetServer] Error serving file:`, err);
      res.end();
    });
  }

  /** 请求路径是否落在某个内置库目录内（按最长前缀匹配，题库与棋谱库分开）。 */
  private matchLibrary(filePath: string): { prefix: string; name: string } | null {
    const normalized = filePath.replace(/^\/+/, '').split('?')[0].replace(/\\/g, '/');
    // 定式题库 quiz-* 与 trie 树同目录，但不纳入全量下载（用户 2026-11-17 明确排除）
    if (path.basename(normalized).startsWith('quiz-')) return null;
    const hit = this.libraryDirs
      .filter(l => normalized === l.prefix || normalized.startsWith(l.prefix + '/'))
      .sort((a, b) => b.prefix.length - a.prefix.length)[0];
    return hit ?? null;
  }

  /**
   * 确保某内置库已全量下载到本地（清单驱动补齐）。
   *
   * 只有缓存未命中才会走到这里，因此不能用「完成标记」短路——那样恰好会漏掉
   * 触发本次请求的那个缺失文件。改为按清单逐个检查、缺哪个补哪个：
   *   首次触发  -> 全部缺失，串行拉全（即「全量下载」）
   *   下载中断  -> 下次只补剩下的，不重复下
   *   库有新增  -> 补齐新文件
   *   已完整    -> 仅本地 stat 检查，零网络请求
   *
   * 库级锁保证同一时刻该库只有一个补齐任务在跑；并发的其它业务共享同一个
   * Promise、等待它完成后直接读本地缓存。库内【串行】await 逐个下载，绝不并发。
   * 清单由 devtools/build-assets.mjs 生成，不进 web-resources.zip。
   */
  private ensureLibrary(prefix: string, name: string): Promise<void> {
    const inFlight = this.libraryFlights.get(name);
    if (inFlight) return inFlight;

    // 全局串行：把本库补齐挂到队列尾部，前一个库补完才轮到本库。
    // 吞掉前一个任务的失败，避免一个库失败把后面全部短路。
    const flight = this.libraryQueue
      .catch(() => {})
      .then(() => {
        console.log(`[AssetServer] Library queue: start ${name}`);
        return this.doEnsureLibrary(prefix, name);
      })
      .finally(() => {
        this.libraryFlights.delete(name);
        console.log(`[AssetServer] Library queue: release ${name}`);
      });
    this.libraryFlights.set(name, flight);
    this.libraryQueue = flight;
    return flight;
  }

  private async doEnsureLibrary(prefix: string, name: string): Promise<void> {
    const libDir = path.join(this.cacheDir, prefix);
    console.log(`[AssetServer] Library ensure start: ${name}`);
    const filename = `内置库 ${name}`;
    this.onDemandCallback?.onDownloadStart(filename, -1);
    try {
      fs.mkdirSync(libDir, { recursive: true });

      // 清单本身也按需下载
      const manifestFile = path.join(libDir, AssetServer.LIBRARY_MANIFEST);
      if (!fs.existsSync(manifestFile) || fs.statSync(manifestFile).size === 0) {
        await this.downloadFileWithProgress(
          `${this.remoteBase}/${prefix}/${AssetServer.LIBRARY_MANIFEST}`, manifestFile);
      }
      const payload = JSON.parse(fs.readFileSync(manifestFile, 'utf-8')) as { files?: string[] };
      const files = (payload.files ?? []).filter(
        f => f && !f.includes('..') && !f.startsWith('/'));
      console.log(`[AssetServer] Library ${name} manifest: ${files.length} files`);

      // 【关键】串行：await 逐个下载，绝不并发
      let downloaded = 0;
      for (let i = 0; i < files.length; i++) {
        const rel = files[i];
        const dest = path.join(libDir, rel);
        if (fs.existsSync(dest) && fs.statSync(dest).size > 0) continue;
        const encoded = rel.split('/').map(encodeURIComponent).join('/');
        await this.downloadFileWithProgress(`${this.remoteBase}/${prefix}/${encoded}`, dest);
        downloaded++;
        console.log(`[AssetServer] Library ${name}: ${i + 1}/${files.length} ${rel}`);
      }
      console.log(`[AssetServer] Library ensure done: ${name} (${downloaded} downloaded, ${files.length} total)`);
    } catch (err) {
      console.error(`[AssetServer] Library ensure failed: ${name}`, err);
      throw err;
    } finally {
      this.onDemandCallback?.onDownloadComplete(filename);
    }
  }

  /**
   * 从远程下载并返回
   */
  private downloadAndServe(filePath: string, res: http.ServerResponse): void {
    const remoteUrl = `${this.remoteBase}/${filePath}`;
    const cachedFile = path.join(this.cacheDir, filePath);

    const filename = path.basename(filePath);
    this.onDemandCallback?.onDownloadStart(filename, -1);

    const progress = (loaded: number, total: number) =>
      this.onDemandCallback?.onDownloadProgress(filename, loaded, total);

    const attempt = (retryLeft: number): void => {
      this.downloadFileWithProgress(remoteUrl, cachedFile, progress)
        .then(() => {
          this.onDemandCallback?.onDownloadComplete(filename);
          this.serveFile(cachedFile, res);
        })
        .catch((err) => {
          console.error(`[AssetServer] Download failed (${filePath}, retryLeft=${retryLeft}):`, err);
          // 清掉可能损坏的缓存残 file 后重试一次，覆盖本地状态异常 / 瞬时网络
          if (retryLeft > 0) {
            try {
              if (fs.existsSync(cachedFile)) fs.unlinkSync(cachedFile);
            } catch (e) {
              console.warn(`[AssetServer] Cannot clean ${cachedFile}:`, e);
            }
            attempt(retryLeft - 1);
            return;
          }
          this.onDemandCallback?.onDownloadComplete(filename);
          if (!res.headersSent) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end(`404 Not Found: ${filePath}`);
          } else {
            res.end();
          }
        });
    };
    attempt(1);
  }

  /**
   * 带进度的下载文件
   */
  private async downloadFileWithProgress(
    url: string,
    destFile: string,
    progressCallback?: (loaded: number, total: number) => void
  ): Promise<void> {
    // 每个目标文件一个 in-flight 下载：并发请求共享同一个 Promise，
    // 不再各写一份 <dest>.tmp、各 rename 一次（这正是冲突来源）。
    const key = path.resolve(destFile);
    const inFlight = this.downloadFlights.get(key);
    if (inFlight) return inFlight;

    const flight = this.doDownloadFileWithProgress(url, destFile, progressCallback)
      .finally(() => this.downloadFlights.delete(key));
    this.downloadFlights.set(key, flight);
    return flight;
  }

  /** 实际下载体：仅由 downloadFileWithProgress 取得「文件锁」后调用。 */
  private async doDownloadFileWithProgress(
    url: string,
    destFile: string,
    progressCallback?: (loaded: number, total: number) => void
  ): Promise<void> {
    // 二次检查：排队等待期间文件可能已被前一个下载写好，直接读缓存即可。
    // 只认「非空」的已有文件：0 字节多半是上次中断留下的残 file，必须重下。
    if (fs.existsSync(destFile) && fs.statSync(destFile).size > 0) return;
    // 0 字节多半是上次中断留下的残 file；Windows 上 renameSync 覆盖已存在文件
    // 可能失败（EPERM/EEXIST），先清掉再下。
    if (fs.existsSync(destFile)) {
      try {
        fs.unlinkSync(destFile);
        console.log(`[AssetServer] Removed stale empty file: ${destFile}`);
      } catch (err) {
        console.warn(`[AssetServer] Cannot remove stale file ${destFile}:`, err);
      }
    }

    const parentDir = path.dirname(destFile);
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true });
    }

    return new Promise((resolve, reject) => {
      const client = url.startsWith('https') ? https : http;
      // 唯一临时文件名：并发（或跨进程 / 上次崩溃残留）不会互相覆盖同一份 .tmp
      const tempFile = `${destFile}.${process.pid}.${randomUUID()}.tmp`;
      const file = fs.createWriteStream(tempFile);
      let loadedBytes = 0;
      let totalBytes = 0;

      client.get(url, { headers: { 'Accept-Encoding': 'identity' } }, (response) => {
        if (response.statusCode === 301 || response.statusCode === 302 || response.statusCode === 307 || response.statusCode === 308) {
          const location = response.headers.location;
          if (location) {
            file.close();
            fs.unlinkSync(tempFile);
            const fullUrl = location.startsWith('http') ? location : new URL(location, url).toString();
            // 递归走实际体，绕开锁外壳：否则会命中当前 flight 自己而死锁
            this.doDownloadFileWithProgress(fullUrl, destFile, progressCallback).then(resolve).catch(reject);
            return;
          }
        }

        if (response.statusCode !== 200) {
          file.close();
          fs.unlinkSync(tempFile);
          reject(new Error());
          return;
        }

        totalBytes = parseInt(response.headers['content-length'] || '0', 10);

        response.on('data', (chunk: Buffer) => {
          loadedBytes += chunk.length;
          if (progressCallback && totalBytes > 0) {
            progressCallback(loadedBytes, totalBytes);
          }
        });

        response.pipe(file);

        file.on('finish', () => {
          file.close();
          try {
            fs.renameSync(tempFile, destFile);
          } catch (err) {
            // 并发（或另一进程刚写好）时 rename 可能失败；若目标已是完整文件
            // 则视为成功，避免把一个本可正常服务的请求误判为下载失败。
            try {
              if (!(fs.existsSync(destFile) && fs.statSync(destFile).size > 0)) throw err;
              try { fs.unlinkSync(tempFile); } catch {}
              console.log(`[AssetServer] rename lost race, target already present: ${destFile}`);
            } catch (e2) {
              reject(e2);
              return;
            }
          }
          resolve();
        });
      }).on('error', (err) => {
        file.close();
        try { fs.unlinkSync(tempFile); } catch {}
        reject(err);
      });
    });
  }

  /** 不带进度的下载：直接复用带锁的下载路径，避免两套临时文件逻辑各自为政。 */
  private async downloadFile(url: string, destFile: string): Promise<void> {
    return this.downloadFileWithProgress(url, destFile);
  }

  /**
   * 处理代理请求
   *
   * 上游 3xx 在代理侧内部跟随，只把最终响应回给前端。浏览器 fetch 拿到一个
   * 没有 Location 的 302 时无法自行跟随（CORS 下 Location 也读不到），典型场景
   * 是微信公众号文章的 302 -> 302 -> 200 链路。对齐 Android ProxyHandler 使用的
   * OkHttpClient（AssetServer.kt 显式 followRedirects(true) / followSslRedirects(true)）。
   */
  private handleProxy(req: http.IncomingMessage, res: http.ServerResponse): void {
    const query = url.parse(req.url || '', true).query;
    const targetUrl = query.url as string;

    if (!targetUrl) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'missing url parameter' }));
      return;
    }

    if (targetUrl.startsWith('http://127.0.0.1:8765') || targetUrl.startsWith('http://localhost:8765')) {
      const localPath = targetUrl.replace(/^https?:\/\/127\.0\.0\.1:8765/, '').replace(/^https?:\/\/localhost:8765/, '');
      console.log(`[AssetServer] Proxy target is local, serving directly: ${localPath}`);
      this.serveStatic(localPath, res);
      return;
    }

    const diagnosticId = randomUUID().slice(0, 8);
    let diagnosticTarget: URL;
    try {
      diagnosticTarget = new URL(targetUrl);
    } catch {
      diagnosticTarget = new URL('http://invalid.local/');
    }
    // 诊断日志不输出完整 query、Cookie 或鉴权值，避免把临时票据写入日志。
    console.log(`[AssetServer][ProxyDiag:${diagnosticId}] start ${req.method || 'GET'} ${diagnosticTarget.origin}${diagnosticTarget.pathname} queryKeys=${[...diagnosticTarget.searchParams.keys()].join(',') || '-'}`);

    /** 明确的 JSON 错误（只发一次），不把半成品 3xx 静默丢给前端。 */
    const fail = (status: number, error: string, detail?: string): void => {
      if (res.headersSent) { res.end(); return; }
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Expose-Headers': 'X-Set-Cookie',
      });
      res.end(JSON.stringify(detail ? { error, detail } : { error }));
    };

    let initialUrl: URL;
    try {
      initialUrl = new URL(targetUrl);
    } catch {
      fail(400, 'invalid_proxy_url');
      return;
    }

    // 中间跳上游的 Set-Cookie（只取 name=value），仅同 host 时并入下一跳的 Cookie。
    // 微信公众号那条 302 -> 302 -> 200 实测不需要 Cookie，这里只是保持会话语义合理。
    let upstreamCookies: string | null = null;
    // POST/PUT 的 body 先缓冲，重定向时才能把同一份字节重放到每一跳
    // （原来的 req.pipe(proxyReq) 只能喂第一跳）。
    const bodyChunks: Buffer[] = [];

    // 跨 host 时不再透传凭据类头（最小开放）。
    const credentialHeaders = new Set([
      'cookie', 'authorization', 'appkey', 'checksum', 'accesstoken', 'usertoken',
    ]);

    /** 每一跳都复用同一套前端头透传逻辑，不随跳数漂移。 */
    const buildForwardHeaders = (currentUrl: URL): Record<string, string> => {
      const headers: Record<string, string> = {};
      const sameOrigin = currentUrl.origin === initialUrl.origin;

      const userAgent = req.headers['x-user-agent'] || req.headers['user-agent'];
      if (userAgent) headers['User-Agent'] = userAgent as string;

      // 只认请求端显式指定的 x-referer，不回落浏览器自动携带的 referer。
      // 与线上 Worker（weiqi-proxy/index.js: PREFIXED_HEADER_MAP）口径一致：
      // 浏览器访问本地 http://127.0.0.1:8765/... 会自动带一个本地来源 Referer，
      // 透传给微信图片 CDN 会被判为盗链、回 2090 字节占位图而非真图。
      const referer = req.headers['x-referer'];
      if (referer) headers['Referer'] = referer as string;

      // 只转发调用方显式指定的目标 Cookie。浏览器自动附带的本地宿主 Cookie
      //（例如 127.0.0.1 的会话 Cookie）绝不能泄漏给第三方站点。
      const cookie = req.headers['x-cookie'];
      if (sameOrigin && cookie) headers['Cookie'] = cookie as string;

      const contentType = req.headers['content-type'];
      if (contentType) headers['Content-Type'] = contentType as string;

      // 透传其他自定义请求头（签名头等，如 AppKey, CheckSum, accesstoken, Nonce, timestamp 等）
      const passthroughHeaders = [
        'appkey', 'checksum', 'accesstoken', 'nonce', 'curtime',
        'timestamp', 'usertoken', 'version', 'platform', 'uuid',
        'accept', 'accept-language', 'authorization',
      ];
      for (const h of passthroughHeaders) {
        if (!sameOrigin && credentialHeaders.has(h)) continue;
        const value = req.headers[h];
        if (value) headers[h] = value as string;
      }

      // 浏览器不能直接设置的请求头由 WebFetchTool 封装为
      // X-Target-Header-<原始头名>。这里按原始名称还原，避免逐个增加白名单。
      const targetHeaderPrefix = 'x-target-header-';
      for (const [name, value] of Object.entries(req.headers)) {
        if (!name.startsWith(targetHeaderPrefix) || typeof value !== 'string') continue;
        const targetName = name.slice(targetHeaderPrefix.length);
        if (!targetName || targetName.startsWith('proxy-')
          || ['host', 'connection', 'content-length', 'transfer-encoding', 'upgrade',
            'keep-alive', 'te', 'trailer', 'cookie', 'authorization'].includes(targetName)) {
          continue;
        }
        headers[targetName] = value;
      }

      if (sameOrigin && upstreamCookies) {
        headers['Cookie'] = headers['Cookie']
          ? `${headers['Cookie']}; ${upstreamCookies}`
          : upstreamCookies;
      }
      return headers;
    };

    /** 把最终响应（含最终 status / content-type / 正文 / X-Set-Cookie）回给前端。 */
    const relayFinal = (proxyRes: http.IncomingMessage): void => {
      const headers: Record<string, string> = {
        'Content-Type': proxyRes.headers['content-type'] || 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Expose-Headers': 'X-Set-Cookie',
      };

      const setCookies = proxyRes.headers['set-cookie'];
      if (setCookies) headers['X-Set-Cookie'] = setCookies.join('; ');

      const status = proxyRes.statusCode || 200;
      const responseHeaderNames = [
        'content-type', 'server', 'via', 'date', 'location',
        'www-authenticate', 'cf-ray', 'x-cache', 'x-request-id',
      ];
      const responseHeaders: Record<string, string | string[] | undefined> = {};
      for (const name of responseHeaderNames) {
        const value = proxyRes.headers[name];
        if (value !== undefined) responseHeaders[name] = value;
      }
      if (proxyRes.headers['set-cookie']) responseHeaders['set-cookie'] = '[redacted]';
      console.log(`[AssetServer][ProxyDiag:${diagnosticId}] final status=${status} remote=${proxyRes.socket.remoteAddress || '-'} headers=${JSON.stringify(responseHeaders)}`);

      // 旁路观察响应正文前 2KB，不改变原始流转发；只用于定位上游拒绝原因。
      const diagnosticChunks: Buffer[] = [];
      let diagnosticBytes = 0;
      proxyRes.on('data', (chunk: Buffer) => {
        if (diagnosticBytes >= 2048) return;
        const remaining = 2048 - diagnosticBytes;
        const sample = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        diagnosticChunks.push(sample);
        diagnosticBytes += sample.length;
      });
      proxyRes.on('end', () => {
        const sample = Buffer.concat(diagnosticChunks).toString('utf8')
          .replace(/[\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F]/g, ' ');
        console.log(`[AssetServer][ProxyDiag:${diagnosticId}] bodySample=${JSON.stringify(sample)} capturedBytes=${diagnosticBytes} truncated=${!proxyRes.complete || diagnosticBytes >= 2048}`);
      });

      res.writeHead(status, headers);
      proxyRes.pipe(res);
    };

    const visit = (currentUrl: URL, redirects: number): void => {
      if (redirects > PROXY_MAX_REDIRECT_HOPS) {
        fail(502, 'proxy_too_many_redirects', `exceeded ${PROXY_MAX_REDIRECT_HOPS} redirect hops`);
        return;
      }
      if (currentUrl.protocol !== 'http:' && currentUrl.protocol !== 'https:') {
        fail(400, 'proxy_unsupported_protocol', currentUrl.protocol);
        return;
      }

      const client = currentUrl.protocol === 'https:' ? https : http;
      const forwardHeaders = buildForwardHeaders(currentUrl);
      const safeHeaders: Record<string, string> = {};
      for (const [name, value] of Object.entries(forwardHeaders)) {
        safeHeaders[name] = /^(cookie|authorization|proxy-authorization|x-api-key)$/i.test(name)
          ? '[redacted]'
          : String(value);
      }
      console.log(`[AssetServer][ProxyDiag:${diagnosticId}] hop=${redirects} request=${req.method || 'GET'} ${currentUrl.origin}${currentUrl.pathname} headers=${JSON.stringify(safeHeaders)}`);

      const options: https.RequestOptions = {
        hostname: currentUrl.hostname,
        port: currentUrl.port || (currentUrl.protocol === 'https:' ? 443 : 80),
        path: currentUrl.pathname + currentUrl.search,
        method: req.method,
        headers: forwardHeaders,
      };

      const proxyReq = client.request(options, (proxyRes) => {
        const status = proxyRes.statusCode || 0;
        // RFC 7231 / RFC 7538 定义的重定向状态码；304 等不在此列。
        if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
          // 中间跳的正文不往前端发；收干净以便连接复用。
          proxyRes.resume();
          const location = proxyRes.headers.location;
          if (!location) {
            fail(502, 'proxy_redirect_missing_location', `HTTP ${status} without Location`);
            return;
          }
          let nextUrl: URL;
          try {
            // 相对 Location 基于当前 URL 补全（也接受绝对 URL）。
            nextUrl = new URL(location, currentUrl);
          } catch {
            fail(502, 'proxy_invalid_redirect_location', location);
            return;
          }
          const setCookies = proxyRes.headers['set-cookie'];
          if (setCookies) {
            const pairs = setCookies.map((c) => c.split(';')[0]);
            upstreamCookies = upstreamCookies
              ? `${upstreamCookies}; ${pairs.join('; ')}`
              : pairs.join('; ');
          }
          console.log(`[AssetServer] Proxy redirect ${status}: ${currentUrl.toString()} -> ${nextUrl.toString()}`);
          visit(nextUrl, redirects + 1);
          return;
        }

        relayFinal(proxyRes);
      });

      // 只观察 TLS 握手结果，不设置 TLS 参数、不改变请求或证书校验行为。
      // secureConnect 对新连接触发；连接池复用的已握手 socket 则立即读取现有状态。
      proxyReq.on('socket', (rawSocket) => {
        if (!(rawSocket instanceof tls.TLSSocket)) return;
        const socket = rawSocket;
        const logTls = (): void => {
          try {
            const cipher = socket.getCipher();
            const certificate = socket.getPeerCertificate();
            const tlsInfo = {
              remote: socket.remoteAddress || '-',
              servername: socket.servername || currentUrl.hostname,
              protocol: socket.getProtocol(),
              alpn: socket.alpnProtocol || 'none',
              cipher: cipher?.standardName || cipher?.name || '-',
              authorized: socket.authorized,
              authorizationError: socket.authorizationError || undefined,
              openssl: process.versions.openssl || '-',
              certificate: certificate && Object.keys(certificate).length > 0 ? {
                subjectCN: certificate.subject?.CN || '-',
                issuerCN: certificate.issuer?.CN || '-',
                validTo: certificate.valid_to || '-',
                fingerprint256: certificate.fingerprint256 || '-',
              } : undefined,
            };
            console.log(`[AssetServer][ProxyDiag:${diagnosticId}] tls ${JSON.stringify(tlsInfo)}`);
          } catch (err) {
            // 诊断失败绝不能影响代理请求。
            console.warn(`[AssetServer][ProxyDiag:${diagnosticId}] tls diagnostics unavailable:`, err);
          }
        };
        if (socket.getProtocol() && socket.getProtocol() !== 'unknown') {
          logTls();
        } else {
          socket.once('secureConnect', logTls);
        }
      });

      proxyReq.on('error', (err) => {
        console.error(`[AssetServer] Proxy error:`, err);
        fail(500, 'proxy_failed');
      });

      for (const chunk of bodyChunks) proxyReq.write(chunk);
      proxyReq.end();
    };

    if (req.method === 'POST' || req.method === 'PUT') {
      req.on('data', (chunk: Buffer) => bodyChunks.push(chunk));
      req.on('end', () => visit(initialUrl, 0));
      req.on('error', () => fail(500, 'proxy_failed'));
    } else {
      visit(initialUrl, 0);
    }
  }

  /**
   * 检查并更新版本，然后预下载核心资源
   */
  async checkAndUpdateVersion(progressCallback?: (stage: string, progress: number) => void): Promise<boolean> {
    const flagFile = path.join(app.getPath('userData'), 'allow-upgrade.txt');
    const hasUpgradeFlag = fs.existsSync(flagFile);

    if (hasUpgradeFlag) {
      fs.unlinkSync(flagFile);
      console.log('[AssetServer] Upgrade flag found, checking version...');
    } else {
      console.log('[AssetServer] No upgrade flag, checking if resources exist...');
    }

    // 阶段1：版本检查 + 缓存清理（仅升级标记触发）
    let versionChanged = false;
    let remoteVersion: string | null = null;

    if (hasUpgradeFlag) {
      progressCallback?.('检查版本更新', 5);

      const localVersion = this.versionManager.readLocalVersion();
      
      try {
        remoteVersion = await this.versionManager.fetchRemoteVersion();
      } catch (err) {
        console.warn('[AssetServer] Failed to fetch remote version:', err);
      }

      console.log(`[AssetServer] Local version: ${localVersion}, Remote version: ${remoteVersion}`);

      versionChanged = localVersion !== remoteVersion;

      if (versionChanged) {
        console.log("[AssetServer] Version changed, clearing cache (preserving models/*.gz)");
        
        let deletedCount = 0;
        let preservedCount = 0;
        
        if (fs.existsSync(this.cacheDir)) {
          deletedCount = this.deleteFilesRecursively(this.cacheDir, this.cacheDir, (relativePath: string) => {
            const shouldPreserve = relativePath.replace(/\\/g, "/").startsWith("models/") && relativePath.endsWith(".gz");
            if (shouldPreserve) {
              console.log(`[AssetServer] Preserving: ${relativePath}`);
              preservedCount++;
            }
            return !shouldPreserve;
          });
          
          console.log(`[AssetServer] Cache cleared: deleted ${deletedCount} files, preserved ${preservedCount} files`);
        }
      } else {
        console.log('[AssetServer] Version up to date');
      }
    }

    // 阶段2：预下载资源
    // - 有升级标记：必须预下载
    // - 无升级标记：检查资源是否存在，不存在才预下载
    const needPreload = hasUpgradeFlag || !this.hasCoreResources();

    if (needPreload) {
      console.log('[AssetServer] Preloading resources...');
      await this.preloadCoreAssets(progressCallback);

      // 预下载成功后，保存版本号
      if (versionChanged && remoteVersion) {
        console.log(`[AssetServer] Preload success, saving new version: ${remoteVersion}`);
        this.versionManager.saveLocalVersion(remoteVersion);
      }
    } else {
      console.log('[AssetServer] Resources already exist, skipping preload');
      progressCallback?.('资源已就绪', 100);
    }

    return versionChanged;
  }

  /**
   * 递归删除文件（保留符合条件的文件）
   */
  private deleteFilesRecursively(dir: string, baseDir: string, shouldDelete: (relativePath: string) => boolean): number {
    if (!fs.existsSync(dir)) return 0;
    
    let deletedCount = 0;
    const items = fs.readdirSync(dir);
    
    for (const item of items) {
      const fullPath = path.join(dir, item);
      const relativePath = path.relative(baseDir, fullPath).replace(/\\/g, "/");
      const stat = fs.statSync(fullPath);
      
      if (stat.isDirectory()) {
        deletedCount += this.deleteFilesRecursively(fullPath, baseDir, shouldDelete);
        
        if (fs.readdirSync(fullPath).length === 0) {
          fs.rmdirSync(fullPath);
          console.log(`[AssetServer] Removed empty directory: ${relativePath}`);
        }
      } else {
        if (shouldDelete(relativePath)) {
          try {
            fs.unlinkSync(fullPath);
            deletedCount++;
          } catch (err) {
            console.warn(`[AssetServer] Failed to delete: ${relativePath}`, err);
          }
        }
      }
    }
    
    return deletedCount;
  }

  /**
   * 检查核心资源是否存在
   */
  private hasCoreResources(): boolean {
    for (const resource of CORE_RESOURCES) {
      const filePath = path.join(this.cacheDir, resource);
      if (!fs.existsSync(filePath)) {
        console.log(`[AssetServer] Core resource missing: ${resource}`);
        return false;
      }
    }
    return true;
  }

  /**
   * 预下载核心资源
   * 
   * 下载 web-resources.zip 并解压到缓存目录
   */
  async preloadCoreAssets(progressCallback?: (stage: string, progress: number) => void): Promise<void> {
    console.log('[AssetServer] Preloading core assets from zip...');
    await this.preloadFromZip(progressCallback);
  }

  /**
   * 下载 web-resources.zip 并解压（带详细进度）
   */
  private async preloadFromZip(progressCallback?: (stage: string, progress: number) => void): Promise<void> {
    const zipUrl = `${this.remoteBase}/web-resources.zip`;
    const zipFile = path.join(this.cacheDir, 'web-resources.zip.tmp');

    try {
      // 阶段1：下载 zip（带进度）
      await this.downloadZipWithProgress(zipUrl, zipFile, progressCallback);

      const zipSize = fs.statSync(zipFile).size;
      console.log(`[AssetServer] Downloaded web-resources.zip: ${formatMB(zipSize)}MB`);

      // 阶段2：解压（纯 JS，不调用外部命令）
      await this.extractZip(zipFile, progressCallback);

      console.log('[AssetServer] Extracted web-resources.zip');
      progressCallback?.('准备就绪', 100);

    } catch (err) {
      console.warn('[AssetServer] Failed to preload from zip:', err);
      progressCallback?.('资源加载失败', 100);
      throw err;
    } finally {
      // 清理临时 zip 文件
      try {
        if (fs.existsSync(zipFile)) {
          fs.unlinkSync(zipFile);
        }
      } catch {}
    }
  }

  /**
   * 下载 zip 文件并报告进度
   */
  private async downloadZipWithProgress(
    zipUrl: string,
    destFile: string,
    progressCallback?: (stage: string, progress: number) => void
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const client = zipUrl.startsWith('https') ? https : http;
      // 唯一临时名：即便预加载被并发触发，也不会与另一路写同一份临时文件
      const tempFile = `${destFile}.${process.pid}.${randomUUID()}.downloading`;
      const file = fs.createWriteStream(tempFile);

      client.get(zipUrl, { headers: { 'Accept-Encoding': 'identity' } }, (response) => {
        // 处理重定向
        if (response.statusCode === 301 || response.statusCode === 302 || response.statusCode === 307 || response.statusCode === 308) {
          const location = response.headers.location;
          if (location) {
            file.close();
            fs.unlinkSync(tempFile);
            const fullUrl = location.startsWith('http') ? location : new URL(location, zipUrl).toString();
            this.downloadZipWithProgress(fullUrl, destFile, progressCallback).then(resolve).catch(reject);
            return;
          }
        }

        if (response.statusCode !== 200) {
          file.close();
          try { fs.unlinkSync(tempFile); } catch {}
          reject(new Error(`HTTP ${response.statusCode} for ${url}`));
          return;
        }

        const totalBytes = parseInt(response.headers['content-length'] || '0', 10);
        const totalMB = totalBytes > 0 ? formatMB(totalBytes) : '?';

        let loadedBytes = 0;
        let lastReportTime = Date.now();

        response.on('data', (chunk: Buffer) => {
          loadedBytes += chunk.length;

          // 每 300ms 报告一次进度
          const now = Date.now();
          if (now - lastReportTime >= 300) {
            const loadedMB = formatMB(loadedBytes);
            const progress = totalBytes > 0 ? 5 + Math.round((loadedBytes / totalBytes) * 40) : 5;
            progressCallback?.(`下载资源包 (${loadedMB} / ${totalMB} MB)`, progress);
            lastReportTime = now;
          }
        });

        response.pipe(file);

        file.on('finish', () => {
          file.close();

          // 最终进度
          const loadedMB = formatMB(loadedBytes);
          progressCallback?.(`下载资源包 (${loadedMB} / ${totalMB} MB)`, 45);

          // 重命名到正式文件
          try {
            fs.renameSync(tempFile, destFile);
            resolve();
          } catch (err) {
            reject(err);
          }
        });
      }).on('error', (err) => {
        file.close();
        try { fs.unlinkSync(tempFile); } catch {}
        reject(err);
      });
    });
  }

  /**
   * 解压 zip 文件（纯 JS，使用 adm-zip）
   */
  private async extractZip(zipFile: string, progressCallback?: (stage: string, progress: number) => void): Promise<void> {
    progressCallback?.('解压资源', 50);

    return new Promise((resolve, reject) => {
      try {
        const zip = new AdmZip(zipFile);
        const zipEntries = zip.getEntries();
        const totalEntries = zipEntries.length;

        let extractedCount = 0;

        for (const entry of zipEntries) {
          const entryPath = entry.entryName;
          const destPath = path.join(this.cacheDir, entryPath);

          // 安全检查：防止 zip slip
          const normalizedDest = path.resolve(destPath);
          if (!normalizedDest.startsWith(path.resolve(this.cacheDir))) {
            console.warn(`[AssetServer] Zip slip detected, skipping: ${entryPath}`);
            continue;
          }

          if (entry.isDirectory) {
            // 创建目录
            fs.mkdirSync(destPath, { recursive: true });
          } else {
            // 确保父目录存在
            fs.mkdirSync(path.dirname(destPath), { recursive: true });

            // 解压文件
            zip.extractEntryTo(entry, path.dirname(destPath), false, true);
            extractedCount++;
          }

          const progress = 50 + Math.round((extractedCount / totalEntries) * 45);
          progressCallback?.(`解压资源 (${extractedCount}/${totalEntries})`, progress);
        }

        console.log(`[AssetServer] Extracted ${extractedCount} files`);
        resolve();
      } catch (err) {
        reject(err);
      }
    });
  }

  /**
   * 启动服务器
   */
  async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this.handleRequest(req, res));

      this.server.listen(AppConfig.localPort, AppConfig.localHost, () => {
        console.log(`[AssetServer] Server running at ${AppConfig.localServerUrl}`);
        console.log(`[AssetServer] Cache directory: ${this.cacheDir}`);
        console.log(`[AssetServer] Remote base: ${this.remoteBase}`);
        resolve();
      });

      this.server.on('error', reject);
    });
  }

  /**
   * 停止服务器
   */
  stop(): void {
    if (this.server) {
      this.server.close();
      console.log('[AssetServer] Server stopped');
    }
  }

  /**
   * 获取 MIME 类型
   */
  private getMimeType(filename: string): string {
    const ext = filename.split('.').pop()?.toLowerCase() || '';
    return MIME_TYPES[ext] || 'application/octet-stream';
  }
}
