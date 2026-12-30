/**
 * Electron 主进程入口
 */

import { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { extractExternalFileFromArgs } from './utils/external-file-args';
import { AssetServer } from './server/asset-server';
import { BridgeRouter } from './ipc/bridge-router';
import { AppConfig } from './config';
import { setMainWindow } from './window-registry';
import { shouldBypassProxyRequest } from './utils/proxy-bypass';
import { applyNetworkProxy, readNetworkProxyConfig } from './utils/network-proxy';

app.on('login', (event, _webContents, _details, authInfo, callback) => {
  if (!authInfo.isProxy) return;
  const proxy = readNetworkProxyConfig();
  if (!proxy?.username) return;
  event.preventDefault();
  callback(proxy.username, proxy.password || '');
});

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  console.log('[Main] Another instance is already running, quitting...');
  app.quit();
  process.exit(0);
}

app.on('second-instance', (_event, commandLine) => {
  console.log('[Main] Second instance detected, focusing main window');
  if (mainWindow) {
    if (!mainWindow.isVisible()) mainWindow.show();
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
  handleExternalFileFromArgs(commandLine);
});

let pendingSgfFile: string | null = null;
const pendingExternalFiles: string[] = [];
let processingExternalFiles = false;

function isSgfFile(filePath: string): boolean {
  return filePath.toLowerCase().endsWith('.sgf');
}


function handleExternalFileFromArgs(args: string[]) {
  const filePath = extractExternalFileFromArgs(args);
  if (filePath) handleExternalFilePath(filePath);
}

function handleExternalFilePath(filePath: string) {
  console.log('[Main] Found external file:', filePath);
  if (isSgfFile(filePath)) {
    pendingSgfFile = filePath;
    loadSgfFile();
    return;
  }
  pendingExternalFiles.push(filePath);
  void processExternalFileQueue();
}

async function loadSgfFile() {
  if (!pendingSgfFile || !mainWindow) return;

  try {
    const fs = require('fs');
    const path = require('path');
    const sgfContent = fs.readFileSync(pendingSgfFile, 'utf-8');
    const fileName = path.basename(pendingSgfFile);
    console.log('[Main] Loaded SGF file:', fileName, 'size:', sgfContent.length);

    const assistantUrl = `http://${AppConfig.localHost}:${AppConfig.localPort}/assistant/index.html`;
    mainWindow.loadURL(assistantUrl);

    mainWindow.webContents.once('did-finish-load', () => {
      console.log('[Main] Assistant page loaded, sending SGF file...');
      sendSgfToAssistant(sgfContent, fileName);
    });

    pendingSgfFile = null;
  } catch (error) {
    console.error('[Main] Failed to load SGF file:', error);
    pendingSgfFile = null;
  }
}


function getMimeType(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  const types: Record<string, string> = {
    '.pdf': 'application/pdf',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.txt': 'text/plain',
    '.csv': 'text/csv',
    '.tsv': 'text/tab-separated-values',
  };
  return types[extension] || 'application/octet-stream';
}

/** 将桌面端文件交给与 Android 相同的统一文件分发页。 */
async function sendExternalFileToPage(filePath: string): Promise<void> {
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error('主窗口不可用');
  const bytes = fs.readFileSync(filePath);
  const encoded = bytes.toString('base64');
  const chunkSize = 32 * 1024;
  const batchSize = 32;
  const chunks: string[] = [];
  for (let offset = 0; offset < encoded.length; offset += chunkSize) {
    chunks.push(encoded.slice(offset, offset + chunkSize));
  }

  const webContents = mainWindow.webContents;
  for (let offset = 0; offset < chunks.length; offset += batchSize) {
    const batch = chunks.slice(offset, offset + batchSize);
    const script = batch.map((chunk, index) =>
      `window.__weiqiExternalFileChunk&&window.__weiqiExternalFileChunk(${offset + index},${chunks.length},${JSON.stringify(chunk)});`
    ).join('');
    await webContents.executeJavaScript(script);
  }
  await webContents.executeJavaScript(
    `window.__weiqiExternalFileComplete&&window.__weiqiExternalFileComplete(${JSON.stringify(path.basename(filePath))},${JSON.stringify(getMimeType(filePath))});`
  );
}

async function processExternalFileQueue(): Promise<void> {
  if (processingExternalFiles) return;
  processingExternalFiles = true;
  try {
    while (pendingExternalFiles.length > 0 && mainWindow && !mainWindow.isDestroyed()) {
      const filePath = pendingExternalFiles.shift()!;
      try {
        const assistantUrl = `http://${AppConfig.localHost}:${AppConfig.localPort}/assistant/index.html`;
        const url = `http://${AppConfig.localHost}:${AppConfig.localPort}/file-open/index.html`;
        // 外部文件流程以功能助手首页为返回栈底，再进入文件分发页。
        await mainWindow.loadURL(assistantUrl);
        await mainWindow.loadURL(url);
        await sendExternalFileToPage(filePath);
      } catch (error) {
        console.error('[Main] Failed to open external file:', filePath, error);
      }
    }
  } finally {
    processingExternalFiles = false;
  }
}

function sendSgfToAssistant(sgfContent: string, fileName: string) {
  if (!mainWindow) return;

  const message = 'Opened SGF file: ' + fileName + '\n\nSGF content:\n```sgf\n' + sgfContent + '\n```';
  console.log('[Desktop] Sending SGF message, length:', message.length);

  const messageJson = JSON.stringify(message);
  let attempts = 0;
  const maxAttempts = 20;
  const retryInterval = 500;

  const trySend = () => {
    if (!mainWindow) return;
    attempts++;
    mainWindow.webContents.executeJavaScript(
      'window.assistantSendMessage ? (window.assistantSendMessage(' + messageJson + '), "sent") : "not_ready"'
    ).then((result: string) => {
      if (result === 'sent') {
        console.log('[Desktop] SGF message sent successfully (attempt', attempts + ')');
      } else if (attempts < maxAttempts) {
        setTimeout(trySend, retryInterval);
      } else {
        console.error('[Desktop] Failed to send SGF: assistantSendMessage not available after', maxAttempts, 'attempts');
      }
    }).catch((err: Error) => {
      if (attempts < maxAttempts) {
        setTimeout(trySend, retryInterval);
      } else {
        console.error('[Desktop] Failed to send SGF:', err);
      }
    });
  };

  trySend();
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let assetServer: AssetServer | null = null;
let bridgeRouter: BridgeRouter | null = null;

/**
 * 创建加载窗口（显示下载进度）
 */
function createLoadingWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 500,
    height: 320,
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
    title: '围棋助手',
    show: false,
    frame: false,
    resizable: false,
    backgroundColor: '#667eea',
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  return win;
}

/**
 * 更新加载窗口的进度
 */
function updateLoadingProgress(loadingWindow: BrowserWindow, stage: string, progress: number) {
  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: #fff;
    }
    .container { text-align: center; padding: 2rem; }
    h1 { font-size: 28px; margin-bottom: 24px; font-weight: 300; }
    .progress-container { width: 360px; margin-bottom: 16px; }
    .progress-bar {
      width: 100%;
      height: 6px;
      background: rgba(255, 255, 255, 0.3);
      border-radius: 3px;
      overflow: hidden;
    }
    .progress-fill {
      height: 100%;
      background: #fff;
      border-radius: 3px;
      width: ${progress}%;
    }
    .stage-text { margin-top: 16px; font-size: 15px; font-weight: 500; }
    .progress-text { margin-top: 8px; font-size: 14px; opacity: 0.85; }
  </style>
</head>
<body>
  <div class="container">
    <h1>围棋助手</h1>
    <div class="progress-container">
      <div class="progress-bar">
        <div class="progress-fill"></div>
      </div>
    </div>
    <div class="stage-text">${stage}</div>
    <div class="progress-text">${progress}%</div>
  </div>
</body>
</html>`;

  loadingWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      nodeIntegration: false,
      contextIsolation: false,
      webSecurity: true,
    },
    title: 'WeiqiBot',
    show: false,
  });

  mainWindow.maximize();

  mainWindow.webContents.session.webRequest.onBeforeRequest(
    { urls: ['*://*/*'] },
    (details, callback) => {
      const url = details.url;
      
      // 本地资产服务器 / 文件 / data / devtools 等一律放行
      if (url.startsWith('http://127.0.0.1:8765') || url.startsWith('http://localhost:8765')) {
        callback({});
        return;
      }
      
      if (url.startsWith('file://') || url.startsWith('data:')) {
        callback({});
        return;
      }
      
      if (url.includes('devtools') || url.startsWith('chrome-extension://')) {
        callback({});
        return;
      }
      
      // LLM（OpenAI 兼容 /chat/completions）请求直连，跟纯 Web 一样。
      // 不能 redirectURL 到本地代理：带 Authorization 的 POST 经 302 语义会
      // 被降级成 GET、自定义头与 body 全丢，云端返回 401 not authorized。
      // 其余业务 API 继续走代理绕过 CORS，行为不变。
      if (shouldBypassProxyRequest(url, details.resourceType)) {
        callback({});
        return;
      }
      
      if (url.startsWith('http://') || url.startsWith('https://')) {
        // 带凭据 / 带 body 的非简单请求不能 redirectURL：302 语义会把
        // Authorization 等自定义头与 JSON body 全丢（见 3d07cc2 的 LLM 401）。
        // http_fetch_auth（Tavily / GitHub 等配方）本就直连 CORS 友好的 API，
        // 与 Android、纯 Web 一致放行；需要绕 CORS 的业务请求早已拼成同源
        // /proxy?url=... 本地地址，在本函数第一批就放行，不会走到这里。
        // GET / HEAD 资源请求维持原有代理行为不变。
        const method = (details.method || 'GET').toUpperCase();
        if (method !== 'GET' && method !== 'HEAD') {
          callback({});
          return;
        }
        // 读取 renderer 的统一远程代理配置（/proxy 命令写入 localStorage）。
        // 主进程的全局拦截器也必须遵循同一配置，否则会绕过 ProxyProvider。
        const webContents = mainWindow?.webContents;
        void (async () => {
          let targetUrl = url;
          try {
            const configured = await webContents?.executeJavaScript(
              `localStorage.getItem('weiqi.web.proxy.override')`,
              true
            );
            if (typeof configured === 'string' && configured.trim()) {
              const remoteProxyUrl = configured.trim().replace(/\\/+$/, '');
              const parsed = new URL(remoteProxyUrl);
              if (
                (parsed.protocol === 'http:' || parsed.protocol === 'https:')
                && !parsed.username
                && !parsed.password
                && !parsed.search
                && !parsed.hash
                && !url.startsWith(`${remoteProxyUrl}/?url=`)
              ) {
                targetUrl = `${remoteProxyUrl}/?url=${encodeURIComponent(url)}`;
              }
            }
          } catch {
            // Renderer 尚未就绪、localStorage 不可用或配置无效时，保持原有本地代理行为。
          }

          const localProxyUrl = `http://127.0.0.1:8765/proxy/?url=${encodeURIComponent(targetUrl)}`;
          callback({ redirectURL: localProxyUrl });
        })();
        return;
      }
      
      callback({});
    }
  );

  mainWindow.webContents.setUserAgent('WeiqiApp/1.0');

  // Renderer 顶层导航（包括小程序 navigation.open 的 location.assign）不会触发
  // setWindowOpenHandler；必须在主进程拦截并交给系统浏览器，避免应用窗口被站外页面替换。
  const appOrigin = new URL(`http://${AppConfig.localHost}:${AppConfig.localPort}`).origin;

  // Only the trusted top-level app document may request camera/microphone access.
  // Sandboxed mini-app iframes never receive direct media permissions.
  const mediaSession = mainWindow.webContents.session;
  mediaSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const permissionDetails = details && typeof details === 'object' ? details : {};
    const requestingUrl = 'requestingUrl' in permissionDetails ? permissionDetails.requestingUrl : '';
    let trustedOrigin = false;
    let requestingPath = '';
    try {
      const requestUrl = new URL(requestingUrl || '');
      trustedOrigin = requestUrl.origin === appOrigin;
      requestingPath = requestUrl.pathname;
    } catch { /* deny */ }
    const mediaTypes = 'mediaTypes' in permissionDetails ? permissionDetails.mediaTypes : [];
    const audioOnly = Array.isArray(mediaTypes) && mediaTypes.length > 0 && mediaTypes.every(type => type === 'audio');
    const videoOnly = Array.isArray(mediaTypes) && mediaTypes.length > 0 && mediaTypes.every(type => type === 'video');
    const allowed = webContents === mainWindow?.webContents
      && permission === 'media'
      && trustedOrigin
      && ((audioOnly && requestingPath === '/mini-app/index.html') || videoOnly);
    callback(allowed);
  });
  mediaSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    const permissionDetails = details && typeof details === 'object' ? details : {};
    const mediaType = 'mediaType' in permissionDetails ? permissionDetails.mediaType : '';
    const requestingUrl = 'requestingUrl' in permissionDetails ? permissionDetails.requestingUrl : '';
    let miniAppHostPage = false;
    try { miniAppHostPage = new URL(requestingUrl || '').pathname === '/mini-app/index.html'; } catch { /* deny */ }
    return webContents === mainWindow?.webContents
      && permission === 'media'
      && requestingOrigin === appOrigin
      && 'isMainFrame' in permissionDetails && permissionDetails.isMainFrame === true
      && (mediaType === 'video' || (mediaType === 'audio' && miniAppHostPage));
  });
  const openExternalNavigation = (event: Electron.Event, url: string) => {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      event.preventDefault();
      return;
    }
    if (target.origin === appOrigin) return;
    event.preventDefault();
    if (target.protocol === 'http:' || target.protocol === 'https:') {
      const { shell } = require('electron');
      void shell.openExternal(target.href).catch((error: unknown) => {
        console.error('[Main] Failed to open external URL:', error);
      });
    } else {
      console.warn('[Main] Blocked unsupported external navigation:', target.protocol);
    }
  };

  mainWindow.webContents.on('will-navigate', openExternalNavigation);
  mainWindow.webContents.on('will-redirect', openExternalNavigation);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(`http://${AppConfig.localHost}:${AppConfig.localPort}`)) {
      mainWindow?.loadURL(url);
      return { action: 'deny' };
    }
    try {
      const target = new URL(url);
      if (target.protocol === 'http:' || target.protocol === 'https:') {
        const { shell } = require('electron');
        void shell.openExternal(target.href).catch((error: unknown) => {
          console.error('[Main] Failed to open external URL:', error);
        });
      }
    } catch (error) {
      console.warn('[Main] Blocked invalid external URL:', error);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('before-input-event', (event, input) => {
    // Alt+Left always navigates back
    if (input.alt && input.key === 'ArrowLeft') {
      if (mainWindow?.webContents.canGoBack()) {
        mainWindow.webContents.goBack();
      }
      return;
    }
    // Alt+Right always navigates forward
    if (input.alt && input.key === 'ArrowRight') {
      if (mainWindow?.webContents.canGoForward()) {
        mainWindow.webContents.goForward();
      }
      return;
    }
    // Backspace is reserved for text editing. Do not bind it to navigation;
    // users must be able to delete text in every editable control without
    // accidentally leaving the current page.
    if (input.alt && input.key === 'Home') {
      const homeUrl = `http://${AppConfig.localHost}:${AppConfig.localPort}/index.html`;
      mainWindow?.loadURL(homeUrl);
    }
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  const homeUrl = `http://${AppConfig.localHost}:${AppConfig.localPort}/index.html`;
  mainWindow.loadURL(homeUrl);

  if (process.env.NODE_ENV === 'development') {
    mainWindow.webContents.openDevTools();
  }

  // 最小化时隐藏到托盘
  mainWindow.on('minimize', (event: Electron.Event) => {
    event.preventDefault();
    mainWindow?.hide();
  });

  // 关闭时隐藏到托盘，而非真正退出
  mainWindow.on('close', (event: Electron.Event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    setMainWindow(null);
  });

  setMainWindow(mainWindow);
}

/**
 * 创建系统托盘
 */
function createTray() {
  const iconPath = path.join(__dirname, '../../resources/icon.png');
  const icon = nativeImage.createFromPath(iconPath);

  if (icon.isEmpty()) {
    console.error('[Main] Failed to load tray icon from:', iconPath);
    return;
  }

  tray = new Tray(icon.resize({ width: 16, height: 16 }));

  const contextMenu = Menu.buildFromTemplate([
    {
      label: '显示窗口',
      click: () => {
        mainWindow?.show();
        mainWindow?.focus();
      },
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.setToolTip('围棋助手');

  // 双击托盘图标恢复窗口
  tray.on('double-click', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
}

async function startServer() {
  assetServer = new AssetServer();
  await assetServer.start();
  console.log(`[Main] AssetServer started on port ${AppConfig.localPort}`);
}

function setupIPC() {
  bridgeRouter = new BridgeRouter(mainWindow!);
  
  ipcMain.on('bridge', (event, message: string) => {
    try {
      const response = bridgeRouter!.handle(message);
      
      if (response === 'refresh') {
        mainWindow?.webContents.reload();
        event.returnValue = JSON.stringify({ success: true });
        return;
      }
      
      event.returnValue = response;
    } catch (err: any) {
      event.returnValue = JSON.stringify({ error: err.message });
    }
  });

  ipcMain.handle('bridge-async', async (_event, message: string) => {
    return await bridgeRouter!.handleAsync(message);
  });
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024.0;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024.0;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  const gb = mb / 1024.0;
  return `${gb.toFixed(1)} GB`;
}

let downloadStartTime = 0;
let isDownloadHintShown = false;

function showDownloadHint(message: string) {
  if (!isDownloadHintShown) {
    downloadStartTime = Date.now();
    isDownloadHintShown = true;
  }
  
  const elapsed = Date.now() - downloadStartTime;
  if (elapsed >= 1000) {
    mainWindow?.setTitle(`围棋助手 - ${message}`);
  }
}

function hideDownloadHint() {
  mainWindow?.setTitle('围棋助手');
  isDownloadHintShown = false;
  downloadStartTime = 0;
}

let loadingWindow: BrowserWindow | null = null;

app.whenReady().then(async () => {
  try {
    app.setAppUserModelId('com.weiqi.desktop');
    await applyNetworkProxy();

    // 阶段1：创建并启动 AssetServer
    const assetServer = new AssetServer();
    await assetServer.start();
    
    // 阶段2：创建加载窗口
    loadingWindow = createLoadingWindow();
    updateLoadingProgress(loadingWindow, '正在初始化...', 0);
    
    // 阶段3：预下载资源（实时更新加载窗口）
    await assetServer.checkAndUpdateVersion((stage, progress) => {
      console.log(`[Main] Preload: ${stage} ${progress}%`);
      if (loadingWindow && !loadingWindow.isDestroyed()) {
        updateLoadingProgress(loadingWindow, stage, progress);
      }
    });
    
    // 阶段4：关闭加载窗口，创建主窗口
    loadingWindow?.close();
    loadingWindow = null;
    
    createMainWindow();
    loadSgfFile();
    void processExternalFileQueue();
    createTray();

    (global as any).assetServer = assetServer;
    setupIPC();

    assetServer.onDemandCallback = {
      onDownloadStart: (filename: string, sizeBytes: number) => {
        const sizeHint = sizeBytes > 0 ? ` (${formatSize(sizeBytes)})` : '';
        showDownloadHint(`下载中: ${filename}${sizeHint}`);
      },
      onDownloadProgress: (filename: string, loaded: number, total: number) => {
        const progress = total > 0 ? Math.round((loaded / total) * 100) : -1;
        const loadedText = formatSize(loaded);
        const totalText = total > 0 ? formatSize(total) : '';
        
        const message = progress >= 0
          ? `下载 ${filename}: ${loadedText} / ${totalText} (${progress}%)`
          : `下载 ${filename}: ${loadedText}`;
        showDownloadHint(message);
      },
      onDownloadComplete: (filename: string) => {
        hideDownloadHint();
      }
    };

    console.log('[Main] App ready');
    handleExternalFileFromArgs(process.argv);

    app.on('open-file', (event, filePath) => {
      event.preventDefault();
      console.log('[Main] open-file event:', filePath);
      handleExternalFilePath(filePath);
    });

  } catch (error) {
    console.error('[Main] Failed to start app:', error);
    app.quit();
  }
});

app.on('window-all-closed', () => {
  // 托盘模式下窗口全部关闭不退出（Windows/Linux 保活）
  // macOS 保持默认行为
  if (process.platform === 'darwin') {
    return;
  }
  // 不退出，用户通过托盘菜单"退出"
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createMainWindow();
    loadSgfFile();
    void processExternalFileQueue();
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  const assetServer = (global as any).assetServer;
  if (assetServer) {
    assetServer.stop();
  }
  bridgeRouter?.cleanup();
});
