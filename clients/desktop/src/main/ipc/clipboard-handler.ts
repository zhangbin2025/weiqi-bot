/**
 * 剪贴板桥接处理器
 * 
 * 对等 Android ClipboardBridgeHandler
 * 处理 clipboard: 前缀的桥接消息
 */

import { clipboard } from 'electron';

export class ClipboardHandler {
  readonly prefix = 'clipboard:';

  handle(message: string): string {
    const action = message.substring(this.prefix.length);

    switch (action) {
      case 'read':
        return clipboard.readText() || '';
      default: {
        if (action.startsWith('write:')) {
          try {
            const text = JSON.parse(action.substring('write:'.length));
            if (typeof text !== 'string') throw new Error('Clipboard content must be a string');
            clipboard.writeText(text);
            return JSON.stringify({ success: true });
          } catch (error) {
            return JSON.stringify({ error: error instanceof Error ? error.message : String(error) });
          }
        }
        return JSON.stringify({ error: `Unknown clipboard action: ${action}` });
      }

    }
  }
}
