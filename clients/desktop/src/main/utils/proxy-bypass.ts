/**
 * 桌面端请求代理放行判定
 * @module clients/desktop/src/main/utils/proxy-bypass
 *
 * Electron 主进程把业务 GET/HEAD 请求转发到本地代理以绕过 CORS。
 * 页面主框架导航绝不能重定向到 /proxy：否则站外页面会以 localhost
 * 为站点运行，破坏第三方 Cookie、验证码及站点安全上下文。
 */

/** 本地资产服务器端口（与主进程 config.localPort 一致） */
const LOCAL_SERVER_ORIGINS = [
  'http://127.0.0.1:8765',
  'http://localhost:8765',
];

/** GitHub REST API 由插件显式携带 Bearer Token；必须保留原始请求头，不能跨源重定向到本地代理。 */
function isGitHubApiRequest(url: string): boolean {
  try {
    return new URL(url).origin === 'https://api.github.com';
  } catch {
    return false;
  }
}

/** 是否为 OpenAI 兼容的 chat/completions 端点。 */
function isChatCompletionsEndpoint(url: string): boolean {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    return pathname.endsWith('/chat/completions') || pathname.endsWith('/chat/completions/');
  } catch {
    return false;
  }
}

/** 本地资产服务器请求（含 /proxy 自身），一律不走外部代理重定向。 */
export function isLocalServerRequest(url: string): boolean {
  return LOCAL_SERVER_ORIGINS.some(origin => url.startsWith(origin));
}

/** 仅按 URL 判断应直连放行的请求。 */
export function shouldBypassProxy(url: string): boolean {
  if (isLocalServerRequest(url)) return true;
  if (isGitHubApiRequest(url)) return true;
  return isChatCompletionsEndpoint(url);
}

/**
 * 按 Electron 请求上下文判断是否跳过代理。
 * mainFrame 是用户正在打开的网页本身，必须保持原始站点 origin；
 * 子资源与业务 API 仍按原有规则代理，避免影响宿主数据请求。
 */
export function shouldBypassProxyRequest(
  url: string,
  resourceType: string,
): boolean {
  if (resourceType === 'mainFrame') return true;
  return shouldBypassProxy(url);
}
