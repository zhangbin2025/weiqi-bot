/** 用户配置的远程 MCP 连接设置。凭据不属于此配置，单独存放在 secrets 域。 */
export interface RemoteMcpConfig {
  endpoint: string;
  enabled: boolean;
}

const ENDPOINT_KEY = 'weiqi.remoteMcp.endpoint';
const ENABLED_KEY = 'weiqi.remoteMcp.enabled';
const DEFAULT_ENDPOINT = '';

function storage(): Storage | undefined {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage; }
  catch { return undefined; }
}

export function loadRemoteMcpConfig(): RemoteMcpConfig {
  const s = storage();
  if (!s) return { endpoint: DEFAULT_ENDPOINT, enabled: false };
  try {
    return {
      endpoint: s.getItem(ENDPOINT_KEY)?.trim() ?? DEFAULT_ENDPOINT,
      enabled: s.getItem(ENABLED_KEY) === 'true',
    };
  } catch { return { endpoint: DEFAULT_ENDPOINT, enabled: false }; }
}

export function saveRemoteMcpConfig(config: RemoteMcpConfig): void {
  const s = storage();
  if (!s) throw new Error('当前环境无法保存远程配置');
  const endpoint = config.endpoint.trim();
  if (endpoint) {
    const url = new URL(endpoint);
    const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
    if (url.username || url.password) throw new Error('请勿将凭据嵌入 MCP 服务地址');
    if (url.protocol !== 'https:' && !local) throw new Error('远程 MCP 地址必须使用 HTTPS（本机 localhost 除外）');
  }
  s.setItem(ENDPOINT_KEY, endpoint);
  s.setItem(ENABLED_KEY, String(config.enabled));
}

export function setRemoteMcpEnabled(enabled: boolean): void {
  const current = loadRemoteMcpConfig();
  saveRemoteMcpConfig({ ...current, enabled });
}
