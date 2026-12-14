import type { MiniAppHostApi, MiniAppRequest, MiniAppResponse } from '../../../../../application/mini-app/MiniAppTypes';

const BRIDGE_SCRIPT = [
  '(() => {',
  '  let sequence = 0;',
  '  const pending = new Map();',
  "  window.addEventListener('message', (event) => {",
  "    if (event.source !== window.parent || event.data?.channel !== 'weiqi-mini-app:response') return;",
  '    const item = pending.get(event.data.payload?.id);',
  '    if (!item) return;',
  '    pending.delete(event.data.payload.id);',
  "    event.data.payload.ok ? item.resolve(event.data.payload.result) : item.reject(new Error(event.data.payload.error || '宿主调用失败'));",
  '  });',
  '  });',
  "  window.addEventListener('message', (event) => {",
  "    if (event.source !== window.parent || event.data?.channel !== 'weiqi-mini-app:host-diagnostic') return;",
  '    const width = Number(event.data.payload?.window?.innerWidth);',
  '    if (!Number.isFinite(width) || width <= 0) return;',
  "    let viewport = document.querySelector('meta[name=\"viewport\"]');",
  '    if (!viewport) {',
  "      viewport = document.createElement('meta');",
  "      viewport.name = 'viewport';",
  '      document.head.appendChild(viewport);',
  '    }',
  "    viewport.setAttribute('content', 'width=' + Math.round(width) + ', initial-scale=1, viewport-fit=cover');",
  '  });',
  '  const request = (type, payload) => new Promise((resolve, reject) => {',
  '    const id = String(++sequence);',
  '    pending.set(id, { resolve, reject });',
  "    window.parent.postMessage({ channel: 'weiqi-mini-app:request', payload: { id, type, ...payload } }, '*');",
  '  });',
  '  window.miniapp = Object.freeze({',
  "    llm: Object.freeze({ chat: (messages) => request('llm.chat', { messages }) }),",
  '    storage: Object.freeze({',
  "      get: (key) => request('storage.get', { key }),",
  "      set: (key, value) => request('storage.set', { key, value }),",
  '    }),',
  '  });',
  '})();',
].join('\n');

function withSandboxPolicy(html: string): string {
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">`;
  const bridge = '<scr' + 'ipt>' + BRIDGE_SCRIPT + '</scr' + 'ipt>';
  const viewport = '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">';
  const head = html.match(/<head\b[^>]*>/i);
  if (head) {
    const viewportTag = /<meta\s+name=["']viewport["']/i.test(html) ? '' : viewport;
    return html.replace(head[0], head[0] + '\n' + viewportTag + policy + bridge);
  }
  return '<!doctype html><html><head>' + viewport + policy + bridge + '</head><body>' + html + '</body></html>';
}

/** 单 iframe、无同源权限、禁用网络连接的小程序渲染器。 */
export class MiniAppSandbox {
  private frame: HTMLIFrameElement | null = null;
  private readonly onMessage = (event: MessageEvent): void => {
    if (!this.frame?.contentWindow || event.source !== this.frame.contentWindow) return;
    const data = event.data as { channel?: unknown; payload?: MiniAppRequest } | null;
    if (data?.channel !== 'weiqi-mini-app:request' || !data.payload) return;
    void this.handle(data.payload);
  };

  constructor(private readonly hostApi: MiniAppHostApi) {}

  mount(container: HTMLElement, html: string): void {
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
    frame.srcdoc = withSandboxPolicy(html);
    frame.addEventListener('load', () => {
      const rect = frame.getBoundingClientRect();
      const surface = frame.parentElement;
      const surfaceRect = surface?.getBoundingClientRect();
      const root = surface?.parentElement;
      const rootRect = root?.getBoundingClientRect();
      const hostDiagnostic = {
        window: { innerWidth: window.innerWidth, innerHeight: window.innerHeight, outerWidth: window.outerWidth, devicePixelRatio: window.devicePixelRatio, screenWidth: screen.width, screenHeight: screen.height, visualViewport: window.visualViewport ? { width: window.visualViewport.width, height: window.visualViewport.height, scale: window.visualViewport.scale } : null },
        document: { clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth, viewportMeta: document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? 'MISSING' },
        root: rootRect ? { width: rootRect.width, height: rootRect.height, cssWidth: root ? getComputedStyle(root).width : null, display: root ? getComputedStyle(root).display : null } : null,
        surface: surfaceRect ? { width: surfaceRect.width, height: surfaceRect.height, cssWidth: surface ? getComputedStyle(surface).width : null, position: surface ? getComputedStyle(surface).position : null, left: surface ? getComputedStyle(surface).left : null, right: surface ? getComputedStyle(surface).right : null } : null,
        iframe: { width: rect.width, height: rect.height, cssWidth: getComputedStyle(frame).width, position: getComputedStyle(frame).position, left: getComputedStyle(frame).left, right: getComputedStyle(frame).right }
      };
      console.log('[MiniApp host layout diagnostic]', hostDiagnostic);
      frame.contentWindow?.postMessage({ channel: 'weiqi-mini-app:host-diagnostic', payload: hostDiagnostic }, '*');
    }, { once: true });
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
    try {
      let result: unknown;
      switch (request.type) {
        case 'llm.chat':
          result = await this.hostApi.chat(request.messages);
          break;
        case 'storage.get':
          result = await this.hostApi.get(request.key);
          break;
        case 'storage.set':
          await this.hostApi.set(request.key, request.value);
          result = true;
          break;
        default:
          throw new Error('不支持的小程序 API');
      }
      this.respond({ id: request.id, ok: true, result });
    } catch (error) {
      this.respond({
        id: request.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private respond(response: MiniAppResponse): void {
    this.frame?.contentWindow?.postMessage({
      channel: 'weiqi-mini-app:response',
      payload: response,
    }, '*');
  }
}
