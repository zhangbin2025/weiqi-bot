/**
 * 配置桥接处理器
 * 
 * 对等 Android ConfigBridgeHandler
 * 处理 config:* 前缀的桥接消息
 */

import { AppConfig } from '../config';
import * as path from 'path';
import * as fs from 'fs';
import { app } from 'electron';
import { applyNetworkProxy, NETWORK_PROXY_CONFIG_FILE } from '../utils/network-proxy';

export class ConfigHandler {
  readonly prefix = 'config:';

  handle(message: string): string {
    const parts = message.split(':');
    if (parts.length < 2) {
      return JSON.stringify({ error: 'Invalid format' });
    }

    const action = parts[1];

    switch (action) {
      case 'get': {
        const config = {
          localHost: AppConfig.localHost,
          localPort: AppConfig.localPort,
          localServerUrl: AppConfig.localServerUrl,
          homeUrl: AppConfig.homeUrl,
          remoteBase: AppConfig.remoteBase,
          versionUrl: AppConfig.versionUrl,
        };
        const filename = parts[2];
        if (!filename) return JSON.stringify(config);
        if (path.basename(filename) !== filename) return JSON.stringify({ error: 'Invalid filename' });
        const filePath = path.join(app.getPath('userData'), filename);
        return JSON.stringify({
          ...config,
          content: fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null,
        });
      }

      case 'set':
        const payload = parts.slice(2).join(':');
        const colonIdx = payload.indexOf(':');
        if (colonIdx < 0) {
          return JSON.stringify({ error: 'Invalid format. Use: config:set:{filename}:{content}' });
        }
        const filename = payload.substring(0, colonIdx);
        const content = payload.substring(colonIdx + 1);
        
        try {
          if (path.basename(filename) !== filename) return JSON.stringify({ success: false, error: 'Invalid filename' });
          const filePath = path.join(app.getPath('userData'), filename);
          fs.writeFileSync(filePath, content, 'utf-8');
          console.log(`[ConfigHandler] Saved ${filename}`);
          if (filename === NETWORK_PROXY_CONFIG_FILE) {
            void applyNetworkProxy().catch((error) => console.error('[ConfigHandler] Failed to apply network proxy:', error));
          }
          return JSON.stringify({ success: true, file: filename });
        } catch (error: any) {
          return JSON.stringify({ success: false, error: error.message });
        }

      default:
        return JSON.stringify({ error: `Unknown action: ${action}` });
    }
  }
}
