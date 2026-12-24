/**
 * 原生 App / Desktop 网络代理配置。
 * 配置通过既有 config:get / config:set 桥接持久化，不新增桥接接口。
 */
export const NETWORK_PROXY_CONFIG_FILE = 'network-proxy.json';

export interface NetworkProxyConfig {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  password: string;
}

const DEFAULT_CONFIG: NetworkProxyConfig = {
  enabled: false,
  host: '',
  port: 8080,
  username: '',
  password: '',
};

export function isNativeProxyEnvironment(): boolean {
  const isApp = typeof navigator !== 'undefined' && navigator.userAgent.includes('WeiqiApp');
  const isDesktop = typeof window !== 'undefined' &&
    !!(window as Window & { electronAPI?: { isDesktop?: boolean } }).electronAPI?.isDesktop;
  return isApp || isDesktop;
}

export function loadNetworkProxyConfig(): NetworkProxyConfig {
  if (!isNativeProxyEnvironment() || typeof window === 'undefined') return { ...DEFAULT_CONFIG };
  try {
    const raw = window.prompt('config:get:' + NETWORK_PROXY_CONFIG_FILE);
    const response = raw ? JSON.parse(raw) as { content?: string | null } : null;
    if (!response?.content) return { ...DEFAULT_CONFIG };
    const saved = JSON.parse(response.content) as Partial<NetworkProxyConfig>;
    return {
      enabled: saved.enabled === true,
      host: typeof saved.host === 'string' ? saved.host : '',
      port: Number.isInteger(saved.port) ? Number(saved.port) : DEFAULT_CONFIG.port,
      username: typeof saved.username === 'string' ? saved.username : '',
      password: typeof saved.password === 'string' ? saved.password : '',
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveNetworkProxyConfig(config: NetworkProxyConfig): void {
  if (!isNativeProxyEnvironment() || typeof window === 'undefined') {
    throw new Error('本机代理配置仅支持 Android 和 Windows 桌面端');
  }
  const raw = window.prompt(
    'config:set:' + NETWORK_PROXY_CONFIG_FILE + ':' + JSON.stringify(config),
  );
  if (!raw) throw new Error('原生配置桥接未返回结果');
  const result = JSON.parse(raw) as { success?: boolean; error?: string };
  if (result.success !== true) throw new Error(result.error || '写入本机配置失败');
}
