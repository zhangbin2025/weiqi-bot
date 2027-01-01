import type {
  MiniAppDiagnosticEntry, MiniAppHostApi, MiniAppLLMEvent, MiniAppP2PEvent, MiniAppRequest, MiniAppResponse,
} from '../../../../../application/mini-app/MiniAppTypes';
import { createMiniAppDiagnostic } from '../../../../../application/mini-app/MiniAppDiagnostics';
import { buildMiniAppDocument } from './MiniAppDocumentBuilder';
import { restoreMiniAppLLMRequest, serializeMiniAppInputResult } from '../../../../../application/mini-app/MiniAppFileTransfer';

export interface MiniAppTheme {
  backgroundColor: string;
  statusBarStyle: 'dark' | 'light';
}

interface MiniAppWireFile {
  __weiqiFile: true;
  name: string;
  type: string;
  bytes: ArrayBuffer;
}

function restoreMiniAppPdfFile(file: unknown): File {
  const wire = file as Partial<MiniAppWireFile> | undefined;
  if (!wire || wire.__weiqiFile !== true || Object.prototype.toString.call(wire.bytes) !== '[object ArrayBuffer]') {
    throw new Error('PDF 附件正文传输无效');
  }
  return new File([wire.bytes as ArrayBuffer], typeof wire.name === 'string' ? wire.name : 'document.pdf', {
    type: typeof wire.type === 'string' ? wire.type : 'application/pdf',
  });
}

const BRIDGE_SCRIPT = [
  '(() => {',
  '  let sequence = 0;',
  '  const pending = new Map();',
  '  const p2pListeners = new Set();',
  '  const report = (level, source, event, message) => {',
  "    try { window.parent.postMessage({ channel: 'weiqi-mini-app:diagnostic', payload: { level, source, event, message: String(message || '').slice(0, 500) } }, '*'); } catch {}",
  '  };',
  "  const originalWarn = console.warn.bind(console);",
  "  const originalError = console.error.bind(console);",
  "  console.warn = (...args) => { report('warn', 'runtime', 'console.warn', args.map(value => typeof value === 'string' ? value : value instanceof Error ? value.message : '[非文本参数]').join(' ')); originalWarn(...args); };",
  "  console.error = (...args) => { report('error', 'runtime', 'console.error', args.map(value => typeof value === 'string' ? value : value instanceof Error ? value.message : '[非文本参数]').join(' ')); originalError(...args); };",
  "  window.addEventListener('error', (event) => {",
  "    if (event.target && event.target !== window) { const target = event.target; report('error', 'resource', 'resource.error', target.tagName ? String(target.tagName).toLowerCase() + ' 资源加载失败' : '资源加载失败'); return; }",
  "    report('error', 'runtime', 'window.error', (event.message || '脚本运行异常') + (event.lineno ? ' (' + event.filename + ':' + event.lineno + ':' + event.colno + ')' : ''));",
  '  }, true);',
  "  window.addEventListener('unhandledrejection', (event) => { const reason = event.reason; report('error', 'runtime', 'unhandledrejection', reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : '未处理的 Promise 拒绝'); });",
  "  window.addEventListener('securitypolicyviolation', (event) => report('error', 'csp', 'securitypolicyviolation', 'CSP 拦截：' + event.violatedDirective));",
  "  window.addEventListener('message', (event) => {",
  '    if (event.source !== window.parent) return;',
  "    if (event.data?.channel === 'weiqi-mini-app:external-file') {",
  "      const dispatch = () => window.dispatchEvent(new Event('weiqi-miniapp-external-file'));",
  "      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', dispatch, { once: true }); else dispatch();",
  '      return;',
  '    }',
  "    if (event.data?.channel === 'weiqi-mini-app:p2p-event') {",
  "      for (const listener of p2pListeners) { try { listener(event.data.payload); } catch {} }",
  '      return;',
  '    }',
  "    if (event.data?.channel === 'weiqi-mini-app:event') {",
  '      const item = pending.get(event.data.payload?.id);',
  "      if (item && typeof item.onEvent === 'function') { try { item.onEvent(event.data.payload.event); } catch {} }",
  '      return;',
  '    }',
  "    if (event.data?.channel !== 'weiqi-mini-app:response') return;",
  '    const item = pending.get(event.data.payload?.id);',
  '    if (!item) return;',
  '    if (item.timer !== undefined) window.clearTimeout(item.timer);',
  '    pending.delete(event.data.payload.id);',
  "    if (!event.data.payload.ok) { item.reject(new Error(event.data.payload.error || '宿主调用失败')); return; }",
  "    const result = event.data.payload.result;",
  "    if (result && Array.isArray(result.files)) result.files = result.files.map(file => file && file.__weiqiFile === true ? new File([file.bytes], file.name || 'file', { type: file.type || 'application/octet-stream' }) : file);",
  "    item.resolve(result);",
  '  });',
  '  const sendRequest = (type, payload, onEvent, timeoutMs) => new Promise((resolve, reject) => {',
  '    const id = String(++sequence);',
  "    if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) { reject(new Error('timeoutMs 必须是大于 0 的有限数值')); return; }",
  "    const timer = timeoutMs === undefined ? undefined : window.setTimeout(() => { pending.delete(id); reject(new Error('宿主 API 调用超时')); report('error', 'api', 'api.timeout', type + ' 调用超时'); }, timeoutMs);",
  '    pending.set(id, { resolve, reject, onEvent, timer });',
  '    Promise.resolve().then(async () => {',
  '      let body = payload;',
  "      if (type === 'pdf.exportPages' && payload.file) {",
  '        const file = payload.file;',
  "        body = { ...payload, file: { __weiqiFile: true, name: String(file.name || 'file'), type: String(file.type || 'application/pdf'), bytes: await file.arrayBuffer() } };",
  '      }',
  "      if (type === 'llm.execute' && Array.isArray(payload.request?.files)) {",
  "        const files = await Promise.all(payload.request.files.map(async file => ({ __weiqiFile: true, name: String(file.name || 'file'), type: String(file.type || 'application/octet-stream'), bytes: await file.arrayBuffer() })));",
  '        body = { ...payload, request: { ...payload.request, files } };',
  '      }',
  "      window.parent.postMessage({ channel: 'weiqi-mini-app:request', payload: { id, type, ...body } }, '*');",
  '    }).catch(error => { if (timer !== undefined) window.clearTimeout(timer); pending.delete(id); reject(error instanceof Error ? error : new Error(String(error))); });',
  '  });',
  '  window.miniapp = Object.freeze({',
  "    puzzle: Object.freeze({ random: (options = {}) => sendRequest('puzzle.random', { options }), render: (position) => sendRequest('puzzle.render', { position }) }),",
  '    explainer: Object.freeze({',
  "      status: () => sendRequest('explainer.status', {}),",
  "      analyze: (problem) => sendRequest('explainer.analyze', { problem }),",
  "      openModelDialog: () => sendRequest('explainer.open-model-dialog', {}),",
  '    }),',
  '    github: Object.freeze({',
  "      status: () => sendRequest('github.status', {}),",
  "      savePrediction: (record) => sendRequest('github.prediction.save', { record }),",
  "      saveFeedback: (record) => sendRequest('github.feedback.save', { record }),",
  "      readFile: (path) => sendRequest('github.file.read', { path }),",
  "      listDirectory: (path, page) => sendRequest('github.directory.list', { path, page }),",
  "      writeFile: (path, content, sha) => sendRequest('github.file.write', { path, content, sha }),",
  "      listWorkflowRuns: (perPage) => sendRequest('github.workflow-runs.list', { perPage }),",
  '    }),',
  "    clipboard: Object.freeze({ writeText: (text) => sendRequest('clipboard.write', { text }) }),",
  '    p2p: Object.freeze({',
  "      getRoomState: (roomId) => sendRequest('p2p.room-state.get', { roomId }),",
  "      putRoomState: (roomId, expectedVersion, data) => sendRequest('p2p.room-state.put', { roomId, expectedVersion, data }),",
  "      deleteRoomState: (roomId, expectedVersion) => sendRequest('p2p.room-state.delete', { roomId, expectedVersion }),",
  "      create: (roomId) => sendRequest('p2p.create', { roomId }),",
  "      join: (roomId, secret) => sendRequest('p2p.join', { roomId, secret }),",
  "      sendMessage: (sessionId, text) => sendRequest('p2p.message.send', { sessionId, text }),",
  "      sendFile: (sessionId, file, name) => sendRequest('p2p.file.send', { sessionId, file, name: name || file.name || 'file' }),",
  "      sendAudio: (sessionId, recordId) => sendRequest('p2p.audio.send', { sessionId, recordId }),",
  "      pauseFile: (sessionId, transferId) => sendRequest('p2p.file.pause', { sessionId, transferId }),",
  "      resumeFile: (sessionId, transferId) => sendRequest('p2p.file.resume', { sessionId, transferId }),",
  "      cancelFile: (sessionId, transferId) => sendRequest('p2p.file.cancel', { sessionId, transferId }),",
  "      download: (fileId) => sendRequest('p2p.file.download', { fileId }),",
  "      openFile: (filename, mimeType) => sendRequest('p2p.file.open', { filename, mimeType }),",
  "      disconnect: (sessionId) => sendRequest('p2p.disconnect', { sessionId }),",
  "      onEvent: (listener) => { if (typeof listener !== 'function') throw new Error('事件监听器必须是函数'); p2pListeners.add(listener); return () => p2pListeners.delete(listener); },",
  '    }),',
  "    input: Object.freeze({ request: (options) => sendRequest('input.request', { options }) }),",
  "    pdf: Object.freeze({ exportPages: (file, options = {}) => sendRequest('pdf.exportPages', { file, ...options }) }),",
  "    output: Object.freeze({ show: (request) => sendRequest('output.show', { request }) }),",
  '    audio: Object.freeze({',
  '      record: Object.freeze({',
  "        start: () => sendRequest('audio.record.start', {}),",
  "        stop: () => sendRequest('audio.record.stop', {}),",
  "        cancel: () => sendRequest('audio.record.cancel', {}),",
  '      }),',
  "      list: () => sendRequest('audio.list', {}),",
  "      delete: (id) => sendRequest('audio.delete', { recordId: id }),",
  "      rename: (id, name) => sendRequest('audio.rename', { recordId: id, name }),",
  "      download: (id) => sendRequest('audio.download', { recordId: id }),",
  "      exportRecording: (id) => sendRequest('audio.export', { recordId: id }),",
  "      exportBackup: (content, filename) => sendRequest('audio.backup.export', { content, filename }),",
  "      importRecording: (name, mimeType, data) => sendRequest('audio.import', { name, mimeType, data }),",
  "      open: (id, filename) => sendRequest('audio.open', { recordId: id, filename }),",
  "      play: (id) => sendRequest('audio.play', { recordId: id }),",
  "      pause: () => sendRequest('audio.pause', {}),",
  "      resume: () => sendRequest('audio.resume', {}),",
  "      stop: () => sendRequest('audio.stop', {}),",
  '    }),',
  "    llm: Object.freeze({ execute: (request, options = {}) => { const settings = typeof options === 'function' ? { onEvent: options } : (options || {}); return sendRequest('llm.execute', { request, options: { showProgress: settings.showProgress, timeoutMs: settings.timeoutMs } }, settings.onEvent, settings.timeoutMs); } }),",
  '    network: Object.freeze({ fetch: (url, headers) => sendRequest(\'network.fetch\', { url, headers }) }),',
  "    navigation: Object.freeze({ open: ({ path, label, query, handoff } = {}) => sendRequest('navigation.open', { path, label, query, handoff }) }),",
  '    storage: Object.freeze({',
  "      get: (key) => sendRequest('storage.get', { key }),",
  "      set: (key, value) => sendRequest('storage.set', { key, value }),",
  '    }),',
  '  });',
  "  report('info', 'lifecycle', 'document.bridge-ready', '沙箱桥接已就绪');",
  '})();',
].join('\n');

function withSandboxPolicy(html: string): string {
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">`;
  // Do not override mini-app backgrounds: each app owns its visual theme.
  const bridge = '<scr' + 'ipt>' + BRIDGE_SCRIPT + '</scr' + 'ipt>';
  const headEnd = html.toLowerCase().lastIndexOf('</head>');
  if (headEnd >= 0) return html.slice(0, headEnd) + policy + bridge + html.slice(headEnd);
  return '<!doctype html><html><head>' + policy + bridge + '</head><body>' + html + '</body></html>';
}

/** 单 iframe、无同源权限、禁用 iframe 直连网络并通过宿主代理请求的小程序渲染器。 */
export class MiniAppSandbox {
  private frame: HTMLIFrameElement | null = null;
  private readyTimer: number | undefined;
  private readonly llmControllers = new Map<string, AbortController>();
  private bridgeReady = false;
  private externalFilePending = false;
  private readonly onMessage = (event: MessageEvent): void => {
    if (!this.frame?.contentWindow || event.source !== this.frame.contentWindow) return;
    const data = event.data as { channel?: unknown; payload?: MiniAppRequest | Record<string, unknown> } | null;
    if (data?.channel === 'weiqi-mini-app:diagnostic' && data.payload && typeof data.payload === 'object') {
      const payload = data.payload as Record<string, unknown>;
      const level = payload['level'];
      const source = payload['source'];
      const eventName = payload['event'];
      if (eventName === 'document.bridge-ready') {
        this.bridgeReady = true;
        if (this.readyTimer !== undefined) { window.clearTimeout(this.readyTimer); this.readyTimer = undefined; }
        if (this.externalFilePending) this.dispatchExternalFile();
      }
      if ((level === 'info' || level === 'warn' || level === 'error')
        && (source === 'lifecycle' || source === 'runtime' || source === 'resource' || source === 'csp' || source === 'api')
        && typeof eventName === 'string') {
        this.onDiagnostic?.(createMiniAppDiagnostic({
          level, source, event: eventName,
          ...(typeof payload['message'] === 'string' ? { message: this.safeMessage(payload['message']) } : {}),
        }));
      }
      return;
    }
    if (data?.channel !== 'weiqi-mini-app:request' || !data.payload) return;
    void this.handle(data.payload as MiniAppRequest);
  };

  constructor(
    private readonly hostApi: MiniAppHostApi,
    private readonly onLLMStart?: (id: string) => void,
    private readonly onLLMEvent?: (id: string, event: MiniAppLLMEvent) => void,
    private readonly onLLMFinish?: (id: string, error?: string, stopped?: boolean) => void,
    private readonly onDiagnostic?: (entry: MiniAppDiagnosticEntry) => void,
    private readonly onThemeChange?: (theme: MiniAppTheme | null) => void,
  ) {}

  mount(container: HTMLElement, source: string | Record<string, string>): void {
    this.unmount();
    const frame = document.createElement('iframe');
    frame.title = 'Mini App';
    frame.setAttribute('sandbox', 'allow-scripts allow-downloads');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('width', '100%');
    frame.setAttribute('height', '100%');
    frame.style.position = 'absolute';
    frame.style.inset = '0';
    frame.style.display = 'block';
    frame.style.width = '100%';
    frame.style.maxWidth = '100%';
    frame.style.minWidth = '0';
    frame.style.height = '100%';
    frame.style.minHeight = '0';
    frame.style.border = '0';
    const html = typeof source === 'string' ? source : buildMiniAppDocument(source);
    this.onThemeChange?.(this.readTheme(html));
    frame.srcdoc = withSandboxPolicy(html);
    this.frame = frame;
    this.bridgeReady = false;
    window.addEventListener('message', this.onMessage);
    container.replaceChildren(frame);
    this.record('info', 'lifecycle', 'sandbox.mount', '小程序沙箱已挂载');
    this.readyTimer = window.setTimeout(() => {
      this.readyTimer = undefined;
      this.record('error', 'lifecycle', 'document.ready-timeout', '小程序桥接未能在 8 秒内就绪');
    }, 8000);
  }

  unmount(): void {
    this.onThemeChange?.(null);
    window.removeEventListener('message', this.onMessage);
    if (this.readyTimer !== undefined) window.clearTimeout(this.readyTimer);
    this.readyTimer = undefined;
    this.bridgeReady = false;
    this.externalFilePending = false;
    for (const controller of this.llmControllers.values()) controller.abort();
    this.llmControllers.clear();
    if (this.frame) this.record('info', 'lifecycle', 'sandbox.unmount', '小程序沙箱已卸载');
    this.frame?.remove();
    this.frame = null;
  }

  notifyExternalFile(): void {
    this.externalFilePending = true;
    if (this.bridgeReady) this.dispatchExternalFile();
  }

  private dispatchExternalFile(): void {
    this.externalFilePending = false;
    this.frame?.contentWindow?.postMessage({ channel: 'weiqi-mini-app:external-file' }, '*');
  }

  stopLLM(id: string): void {
    this.llmControllers.get(id)?.abort();
  }

  private readTheme(html: string): MiniAppTheme | null {
    const metas = [...html.matchAll(/<meta\b[^>]*>/gi)].map(match => match[0]);
    const getMeta = (name: string): string | undefined => {
      const tag = metas.find(item => new RegExp('name=[\"\\\']' + name + '[\"\\\']', 'i').test(item));
      return tag?.match(/content=[\"']([^\"']+)[\"']/i)?.[1];
    };
    const color = getMeta('theme-color');
    if (!color || !/^#[0-9a-f]{6}$/i.test(color)) return null;
    const declaredStyle = getMeta('status-bar-style');
    const red = Number.parseInt(color.slice(1, 3), 16);
    const green = Number.parseInt(color.slice(3, 5), 16);
    const blue = Number.parseInt(color.slice(5, 7), 16);
    const luminance = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
    return {
      backgroundColor: color.toLowerCase(),
      statusBarStyle: declaredStyle === 'dark' || declaredStyle === 'light' ? declaredStyle : luminance > 0.55 ? 'dark' : 'light',
    };
  }

  private async handle(request: MiniAppRequest): Promise<void> {
    if (!request || typeof request.id !== 'string' || request.id.length > 32) return;
    const isLLM = request.type === 'llm.execute';
    const showProgress = request.type !== 'llm.execute' || request.options?.showProgress !== false;
    const startedAt = Date.now();
    const controller = isLLM ? new AbortController() : undefined;
    if (controller) this.llmControllers.set(request.id, controller);
    if (isLLM && showProgress) this.onLLMStart?.(request.id);
    try {
      let result: unknown;
      switch (request.type) {
        case 'input.request':
          result = await serializeMiniAppInputResult(await this.hostApi.input.request(request.options));
          break;
        case 'pdf.exportPages':
          result = await this.hostApi.pdf.exportPages(restoreMiniAppPdfFile(request.file), {
            pages: request.pages,
            ...(request.filename !== undefined ? { filename: request.filename } : {}),
            ...(request.open !== undefined ? { open: request.open } : {}),
          });
          break;
        case 'clipboard.write':
          if (typeof request.text !== 'string' || !request.text) throw new Error('复制内容无效');
          result = await this.copyText(request.text);
          break;
        case 'output.show':
          await this.hostApi.output.show(request.request);
          result = true;
          break;
        case 'puzzle.random':
          result = await this.hostApi.puzzle.random(request.options);
          break;
        case 'puzzle.render':
          result = await this.hostApi.puzzle.render(request.position);
          break;
        case 'explainer.status':
          result = await this.hostApi.explainer.status();
          break;
        case 'explainer.analyze':
          result = await this.hostApi.explainer.analyze(request.problem);
          break;
        case 'explainer.open-model-dialog':
          await this.hostApi.explainer.openModelDialog();
          result = true;
          break;
        case 'github.status':
          result = await this.hostApi.github.status();
          break;
        case 'github.prediction.save':
          result = await this.hostApi.github.savePrediction(request.record);
          break;
        case 'github.feedback.save':
          result = await this.hostApi.github.saveFeedback(request.record);
          break;
        case 'github.file.read':
          result = await this.hostApi.github.readFile(request.path);
          break;
        case 'github.directory.list':
          result = await this.hostApi.github.listDirectory(request.path, request.page);
          break;
        case 'github.file.write':
          result = await this.hostApi.github.writeFile(request.path, request.content, request.sha);
          break;
        case 'github.workflow-runs.list':
          result = await this.hostApi.github.listWorkflowRuns(request.perPage);
          break;
        case 'llm.execute':
          result = await this.hostApi.llm.execute(restoreMiniAppLLMRequest(request.request), {
            ...(request.options?.showProgress !== undefined
              ? { showProgress: request.options.showProgress }
              : {}),
            ...(request.options?.timeoutMs !== undefined
              ? { timeoutMs: request.options.timeoutMs }
              : {}),
            ...(controller ? { signal: controller.signal } : {}),
            onEvent: (event) => {
              this.respondEvent(request.id, event);
              if (showProgress) this.onLLMEvent?.(request.id, event);
            },
          });
          break;
        case 'storage.get':
          result = await this.hostApi.get(request.key);
          break;
        case 'storage.set':
          await this.hostApi.set(request.key, request.value);
          result = true;
          break;
        case 'audio.record.start':
          result = await this.hostApi.audio.record.start();
          break;
        case 'audio.record.stop':
          result = await this.hostApi.audio.record.stop();
          break;
        case 'audio.record.cancel':
          await this.hostApi.audio.record.cancel();
          result = true;
          break;
        case 'audio.list':
          result = await this.hostApi.audio.list();
          break;
        case 'audio.delete':
          if (!request.recordId) throw new Error('录音 ID 无效');
          await this.hostApi.audio.delete(request.recordId);
          result = true;
          break;
        case 'audio.rename':
          if (!request.recordId || typeof request.name !== 'string') throw new Error('录音名称参数无效');
          result = await this.hostApi.audio.rename(request.recordId, request.name);
          break;
        case 'audio.download':
          if (!request.recordId) throw new Error('录音 ID 无效');
          await this.hostApi.audio.download(request.recordId);
          result = true;
          break;
        case 'audio.export':
          if (!request.recordId) throw new Error('录音 ID 无效');
          result = await this.hostApi.audio.exportRecording(request.recordId);
          break;
        case 'audio.backup.export':
          if (typeof request.content !== 'string' || typeof request.filename !== 'string') throw new Error('绘本备份参数无效');
          await this.hostApi.audio.exportBackup(request.content, request.filename);
          result = true;
          break;
        case 'audio.import':
          if (typeof request.name !== 'string' || typeof request.mimeType !== 'string' || typeof request.data !== 'string') throw new Error('录音备份参数无效');
          result = await this.hostApi.audio.importRecording(request.name, request.mimeType, request.data);
          break;
        case 'audio.open':
          if (!request.recordId) throw new Error('录音 ID 无效');
          await this.hostApi.audio.open(request.recordId, request.filename);
          result = true;
          break;
        case 'audio.play':
          if (!request.recordId) throw new Error('录音 ID 无效');
          await this.hostApi.audio.play(request.recordId);
          result = true;
          break;
        case 'audio.pause':
          await this.hostApi.audio.pause();
          result = true;
          break;
        case 'audio.resume':
          await this.hostApi.audio.resume();
          result = true;
          break;
        case 'audio.stop':
          await this.hostApi.audio.stop();
          result = true;
          break;
        case 'p2p.room-state.get':
          result = await this.hostApi.p2p.getRoomState(request.roomId);
          break;
        case 'p2p.room-state.put':
          result = await this.hostApi.p2p.putRoomState(request.roomId, request.expectedVersion, request.data);
          break;
        case 'p2p.room-state.delete':
          result = await this.hostApi.p2p.deleteRoomState(request.roomId, request.expectedVersion);
          break;
        case 'p2p.create':
          result = await this.hostApi.p2p.create(request.roomId);
          break;
        case 'p2p.join':
          result = await this.hostApi.p2p.join(request.roomId, request.secret);
          break;
        case 'p2p.message.send':
          await this.hostApi.p2p.sendMessage(request.sessionId, request.text);
          result = true;
          break;
        case 'p2p.file.send':
          result = await this.hostApi.p2p.sendFile(request.sessionId, request.file, request.name);
          break;
        case 'p2p.audio.send':
          result = await this.hostApi.p2p.sendAudio(request.sessionId, request.recordId);
          break;
        case 'p2p.file.pause':
          await this.hostApi.p2p.pauseFile(request.sessionId, request.transferId);
          result = true;
          break;
        case 'p2p.file.resume':
          await this.hostApi.p2p.resumeFile(request.sessionId, request.transferId);
          result = true;
          break;
        case 'p2p.file.cancel':
          await this.hostApi.p2p.cancelFile(request.sessionId, request.transferId);
          result = true;
          break;
        case 'p2p.file.download':
          await this.hostApi.p2p.download(request.fileId);
          result = true;
          break;
        case 'p2p.file.open':
          await this.hostApi.p2p.openFile(request.filename, request.mimeType);
          result = true;
          break;
        case 'p2p.disconnect':
          await this.hostApi.p2p.disconnect(request.sessionId);
          result = true;
          break;
        case 'network.fetch':
          result = await this.hostApi.fetch(request.url, request.headers);
          break;
        case 'navigation.open':
          await this.hostApi.navigate(request.path, request.label, request.query, request.handoff);
          result = true;
          break;
        default:
          throw new Error('不支持的小程序 API');
      }
      const networkResponse = request.type === 'network.fetch' && result && typeof result === 'object'
        ? result as { status?: unknown; ok?: unknown }
        : undefined;
      const apiOk = typeof networkResponse?.ok === 'boolean' ? networkResponse.ok : true;
      const message = request.type === 'storage.get'
        ? `存储读取完成（${result === null ? '未命中' : '命中'}）`
        : request.type === 'input.request'
          ? (result === null ? '用户取消资源输入' : '资源输入完成')
          : networkResponse ? (apiOk ? '网络请求完成' : '网络响应状态非成功')
            : '宿主 API 调用完成';
      this.record(apiOk ? 'info' : 'warn', 'api', 'api.completed', message, {
        api: request.type, durationMs: Date.now() - startedAt, ok: apiOk,
        ...(typeof networkResponse?.status === 'number' ? { status: networkResponse.status } : {}),
      });
      if (isLLM && showProgress) this.onLLMFinish?.(request.id);
      this.respond({ id: request.id, ok: true, result });
    } catch (error) {
      if (controller?.signal.aborted) {
        if (showProgress) this.onLLMFinish?.(request.id, undefined, true);
        this.respond({ id: request.id, ok: false, error: 'AI 执行已停止' });
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      this.record('error', 'api', 'api.failed', this.safeMessage(message), {
        api: request.type, durationMs: Date.now() - startedAt, ok: false,
      });
      if (isLLM && showProgress) this.onLLMFinish?.(request.id, message);
      this.respond({ id: request.id, ok: false, error: message });
    } finally {
      if (controller && this.llmControllers.get(request.id) === controller) {
        this.llmControllers.delete(request.id);
      }
    }
  }

  private async copyText(text: string): Promise<boolean> {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.append(textarea);
    textarea.focus();
    textarea.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch { /* 使用 Clipboard API 作为后备 */ }
    finally {
      textarea.remove();
    }
    if (copied) return true;
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    throw new Error('当前环境不支持复制，请手动复制房间号');
  }

  private record(
    level: MiniAppDiagnosticEntry['level'],
    source: MiniAppDiagnosticEntry['source'],
    event: string,
    message: string,
    details: Partial<Pick<MiniAppDiagnosticEntry, 'api' | 'durationMs' | 'ok' | 'status'>> = {},
  ): void {
    this.onDiagnostic?.(createMiniAppDiagnostic({
      level, source, event, message: this.safeMessage(message), ...details,
    }));
  }

  private safeMessage(message: string): string {
    return message
      .replace(/https?:\/\/[^\s"'<>]+/gi, '[URL]')
      .replace(/((?:token|authorization|api[_-]?key|password)\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]')
      .slice(0, 500);
  }

  private respondEvent(id: string, event: MiniAppLLMEvent): void {
    this.frame?.contentWindow?.postMessage({
      channel: 'weiqi-mini-app:event',
      payload: { id, event },
    }, '*');
  }

  emitP2PEvent(event: MiniAppP2PEvent): void {
    this.frame?.contentWindow?.postMessage({ channel: 'weiqi-mini-app:p2p-event', payload: event }, '*');
  }

  private respond(response: MiniAppResponse): void {
    this.frame?.contentWindow?.postMessage({
      channel: 'weiqi-mini-app:response',
      payload: response,
    }, '*');
  }
}
