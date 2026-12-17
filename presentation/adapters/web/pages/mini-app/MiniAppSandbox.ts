import type { MiniAppHostApi, MiniAppLLMEvent, MiniAppRequest, MiniAppResponse } from '../../../../../application/mini-app/MiniAppTypes';
import { buildMiniAppDocument } from './MiniAppDocumentBuilder';

const BRIDGE_SCRIPT = [
  '(() => {',
  '  let sequence = 0;',
  '  const pending = new Map();',
  "  window.addEventListener('message', (event) => {",
  "    if (event.source !== window.parent) return;",
  "    if (event.data?.channel === 'weiqi-mini-app:event') {",
  '      const item = pending.get(event.data.payload?.id);',
  '      if (item && typeof item.onEvent === \'function\') { try { item.onEvent(event.data.payload.event); } catch {} }',
  '      return;',
  '    }',
  "    if (event.data?.channel !== 'weiqi-mini-app:response') return;",
  '    const item = pending.get(event.data.payload?.id);',
  '    if (!item) return;',
  '    pending.delete(event.data.payload.id);',
  "    event.data.payload.ok ? item.resolve(event.data.payload.result) : item.reject(new Error(event.data.payload.error || '宿主调用失败'));",
  '  });',
  '  const sendRequest = (type, payload, onEvent) => new Promise((resolve, reject) => {',
  '    const id = String(++sequence);',
  '    pending.set(id, { resolve, reject, onEvent });',
  "    window.parent.postMessage({ channel: 'weiqi-mini-app:request', payload: { id, type, ...payload } }, '*');",
  '  });',
  '  window.miniapp = Object.freeze({',
  "    input: Object.freeze({ request: () => sendRequest('input.request', {}) }),",
  "    output: Object.freeze({ show: (request) => sendRequest('output.show', { request }) }),",
  "    llm: Object.freeze({ execute: (request, options = {}) => { const settings = typeof options === 'function' ? { onEvent: options } : (options || {}); return sendRequest('llm.execute', { request, options: { showProgress: settings.showProgress } }, settings.onEvent); } }),",
  '    network: Object.freeze({ fetch: (url, headers) => sendRequest(\'network.fetch\', { url, headers }) }),',
  "    navigation: Object.freeze({ open: ({ path, label, query, handoff } = {}) => sendRequest('navigation.open', { path, label, query, handoff }) }),",
  '    storage: Object.freeze({',
  "      get: (key) => sendRequest('storage.get', { key }),",
  "      set: (key, value) => sendRequest('storage.set', { key, value }),",
  '    }),',
  '  });',
  '})();',
].join('\n');

function withSandboxPolicy(html: string): string {
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">`;
  const bridge = '<scr' + 'ipt>' + BRIDGE_SCRIPT + '</scr' + 'ipt>';
  const head = html.match(/<head\b[^>]*>/i);
  if (head) return html.replace(head[0], head[0] + '\n' + policy + bridge);
  return '<!doctype html><html><head>' + policy + bridge + '</head><body>' + html + '</body></html>';
}

/** 单 iframe、无同源权限、禁用 iframe 直连网络并通过宿主代理请求的小程序渲染器。 */
export class MiniAppSandbox {
  private frame: HTMLIFrameElement | null = null;
  private readonly onMessage = (event: MessageEvent): void => {
    if (!this.frame?.contentWindow || event.source !== this.frame.contentWindow) return;
    const data = event.data as { channel?: unknown; payload?: MiniAppRequest } | null;
    if (data?.channel !== 'weiqi-mini-app:request' || !data.payload) return;
    void this.handle(data.payload);
  };

  constructor(
    private readonly hostApi: MiniAppHostApi,
    private readonly onLLMStart?: (id: string) => void,
    private readonly onLLMEvent?: (id: string, event: MiniAppLLMEvent) => void,
    private readonly onLLMFinish?: (id: string, error?: string) => void,
  ) {}

  mount(container: HTMLElement, source: string | Record<string, string>): void {
    this.unmount();
    const frame = document.createElement('iframe');
    frame.title = 'Mini App';
    frame.setAttribute('sandbox', 'allow-scripts');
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
    frame.srcdoc = withSandboxPolicy(html);
    this.frame = frame;
    window.addEventListener('message', this.onMessage);
    container.replaceChildren(frame);
  }

  unmount(): void {
    window.removeEventListener('message', this.onMessage);
    this.frame?.remove();
    this.frame = null;
  }

  private async handle(request: MiniAppRequest): Promise<void> {
    if (!request || typeof request.id !== 'string' || request.id.length > 32) return;
    const isLLM = request.type === 'llm.execute';
    const showProgress = request.type !== 'llm.execute' || request.options?.showProgress !== false;
    if (isLLM && showProgress) this.onLLMStart?.(request.id);
    try {
      let result: unknown;
      switch (request.type) {
        case 'input.request':
          result = await this.hostApi.input.request();
          break;
        case 'output.show':
          await this.hostApi.output.show(request.request);
          result = true;
          break;
        case 'llm.execute':
          result = await this.hostApi.llm.execute(request.request, {
            ...(request.options?.showProgress !== undefined
              ? { showProgress: request.options.showProgress }
              : {}),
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
      if (isLLM && showProgress) this.onLLMFinish?.(request.id);
      this.respond({ id: request.id, ok: true, result });
    } catch (error) {
      if (isLLM && showProgress) this.onLLMFinish?.(request.id, error instanceof Error ? error.message : String(error));
      this.respond({
        id: request.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private respondEvent(id: string, event: MiniAppLLMEvent): void {
    this.frame?.contentWindow?.postMessage({
      channel: 'weiqi-mini-app:event',
      payload: { id, event },
    }, '*');
  }

  private respond(response: MiniAppResponse): void {
    this.frame?.contentWindow?.postMessage({
      channel: 'weiqi-mini-app:response',
      payload: response,
    }, '*');
  }
}
