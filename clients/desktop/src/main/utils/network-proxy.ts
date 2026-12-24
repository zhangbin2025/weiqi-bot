import { app, session } from 'electron';
import * as fs from 'fs';
import * as path from 'path';

export const NETWORK_PROXY_CONFIG_FILE = 'network-proxy.json';

export interface NetworkProxyConfig {
  enabled: boolean;
  host: string;
  port: number;
  username?: string;
  password?: string;
}

export function readNetworkProxyConfig(): NetworkProxyConfig | null {
  try {
    const file = path.join(app.getPath('userData'), NETWORK_PROXY_CONFIG_FILE);
    if (!fs.existsSync(file)) return null;
    const value = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<NetworkProxyConfig>;
    const host = typeof value.host === 'string' ? value.host : '';
    const validHost = /^[a-zA-Z0-9.-]+$/.test(host) || /^[0-9a-fA-F:]+$/.test(host);
    if (value.enabled !== true || !validHost || !Number.isInteger(value.port)
      || Number(value.port) < 1 || Number(value.port) > 65535) return null;
    return {
      enabled: true,
      host,
      port: Number(value.port),
      username: typeof value.username === 'string' ? value.username : '',
      password: typeof value.password === 'string' ? value.password : '',
    };
  } catch {
    return null;
  }
}

/** 应用到 Chromium 网络会话；本地资源服务通过 bypass 规则保持直连。 */
export async function applyNetworkProxy(): Promise<void> {
  const config = readNetworkProxyConfig();
  if (!config) {
    await session.defaultSession.setProxy({ mode: 'direct' });
    return;
  }
  const host = config.host.includes(':') && !config.host.startsWith('[')
    ? '[' + config.host + ']'
    : config.host;
  const proxy = host + ':' + config.port;
  await session.defaultSession.setProxy({
    mode: 'fixed_servers',
    proxyRules: 'http=' + proxy + ';https=' + proxy,
    proxyBypassRules: 'localhost;127.0.0.1;[::1]',
  });
}
