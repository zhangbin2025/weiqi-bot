/**
 * 统一远程 URL 代理地址（localStorage）。
 * @module infrastructure/config/WebProxyOverride
 *
 * 语义：这是「用户数据」——通过 `/proxy <url>` 设置后在纯 Web、Android WebView 和
 * Electron renderer 中共用；`/proxy off` / `/proxy on` 只切换启用开关，不清除已保存的
 * 代理地址，重新 `/proxy on` 会恢复原地址。只有清除站点数据才会删除地址。
 * 普通业务请求与 LLM 请求都从这里读取生效的代理地址；本地代理入口仍由各端保留。
 * 本文件保持纯 tsc 域，不碰 import.meta.env。
 *
 * 校验口径（都可复算、无经验阈值）：
 * - new URL() 标准解析，非法地址直接拒绝；
 * - scheme 只允许 http/https（代理服务端按此协议转发）；
 * - 去尾斜杠：项目拼接口径是 `${proxyUrl}/?url=`，带尾斜杠会变成 `//?url=`；
 * - 拒绝 userinfo / query / fragment：代理基础地址应是纯 origin(+path)，
 *   query 会与 `?url=` 拼接冲突，且能顺带挡住 `?token=...` 这类凭据明文落盘。
 */

const STORAGE_KEY = 'weiqi.web.proxy.override';
const ENABLED_KEY = 'weiqi.web.proxy.enabled';

/** 读取代理启用开关；默认启用，显式关闭后返回 false。 */
export function isWebProxyOverrideEnabled(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true;
    return localStorage.getItem(ENABLED_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** 切换代理启用开关；只改开关，不触碰已保存的代理地址。 */
export function setWebProxyOverrideEnabled(enabled: boolean): void {
  if (typeof localStorage === 'undefined') return;
  if (enabled) localStorage.removeItem(ENABLED_KEY);
  else localStorage.setItem(ENABLED_KEY, 'off');
}

/** 读取生效的代理地址：开关关闭时返回 null，但保留用户配置的地址。 */
export function loadActiveWebProxyOverride(): string | null {
  return isWebProxyOverrideEnabled() ? loadWebProxyOverride() : null;
}

/** 归一化并校验用户输入的代理地址；返回去掉尾斜杠的原始串（保留大小写）。 */
export function normalizeProxyUrl(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('代理地址必须是完整的 http(s) URL，例如 https://api.weiqi.lol');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('代理地址只支持 http:// 或 https://');
  }
  if (url.username || url.password) {
    throw new Error('代理地址不允许携带用户名/密码');
  }
  if (url.search || url.hash) {
    throw new Error('代理地址不能带查询参数或片段（会与 /?url= 拼接口径冲突）');
  }
  return trimmed;
}

/** 读取当前覆盖值；未设置 / 环境无 localStorage / 值损坏时返回 null。 */
export function loadWebProxyOverride(): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return normalizeProxyUrl(raw);
  } catch {
    return null;
  }
}

/** 写入并持久化覆盖值，返回归一化后的地址。 */
export function saveWebProxyOverride(input: string): string {
  const normalized = normalizeProxyUrl(input);
  localStorage.setItem(STORAGE_KEY, normalized);
  return normalized;
}

/** 用户主动清空覆盖值，之后回落环境默认代理。 */
export function clearWebProxyOverride(): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(STORAGE_KEY);
}


/** 本机 / 私网资源属于站内链路，不得送往远程 URL 代理。 */
function isLocalTargetUrl(targetUrl: string): boolean {
  try {
    const url = new URL(targetUrl);
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')
      || host === '::1' || host.startsWith('::ffff:127.')) return true;
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!ipv4) return /^f[cd][0-9a-f]*:/.test(host) || /^fe[89ab][0-9a-f]*:/.test(host);
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 169 && b === 254);
  } catch {
    return false;
  }
}

/** 将目标 URL 包装为远程 URL 代理请求；未配置时原样返回。 */
export function wrapWithRemoteProxy(targetUrl: string): string {
  const proxyUrl = loadActiveWebProxyOverride();
  if (isLocalTargetUrl(targetUrl) || !proxyUrl || targetUrl.startsWith(`${proxyUrl}/?url=`)) return targetUrl;
  return `${proxyUrl}/?url=${encodeURIComponent(targetUrl)}`;
}


/**
 * 构造最终透明代理请求 URL。
 * App：远程代理先包装目标，再由本地 AssetServer 承接；
 * 纯 Web：直接使用远程代理入口。未配置远程覆盖时保留各端原有入口。
 */
export function buildProxyRequestUrl(targetUrl: string, proxyUrl: string): string {
  if (isLocalTargetUrl(targetUrl)) return targetUrl;
  const isApp = typeof navigator !== 'undefined'
    && navigator.userAgent.includes('WeiqiApp');
  if (isApp) {
    const remoteTarget = wrapWithRemoteProxy(targetUrl);
    return `${proxyUrl.replace(/\/+$/, '')}/?url=${encodeURIComponent(remoteTarget)}`;
  }
  const endpoint = loadActiveWebProxyOverride() ?? proxyUrl;
  if (targetUrl.startsWith(`${endpoint}/?url=`)) return targetUrl;
  return `${endpoint.replace(/\/+$/, '')}/?url=${encodeURIComponent(targetUrl)}`;
}
