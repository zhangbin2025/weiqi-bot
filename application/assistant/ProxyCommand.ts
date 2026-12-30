/**
 * /proxy 命令 —— 统一设置、查看和清除远程 URL 代理地址。
 * 配置写入 localStorage，纯 Web、Windows 和 Android 共用。
 */
import { loadWebProxyOverride, saveWebProxyOverride, clearWebProxyOverride } from '../../infrastructure/config/WebProxyOverride';

export interface ProxyCommandDeps {
  renderMessage: (content: string) => Promise<void>;
  openConfigureDialog?: (() => void) | undefined;
  openStatusDialog?: (() => void) | undefined;
}

export function isProxyCommand(raw: string): boolean {
  return raw.trim().split(/\s+/)[0]?.toLowerCase() === '/proxy';
}

function usage(): string {
  return [
    '🌐 **远程 URL 代理**',
    '',
    '| 命令 | 说明 |',
    '|---|---|',
    '| `/proxy` / `/proxy status` | 查看当前代理 |',
    '| `/proxy <url>` | 设置并持久化代理 |',
    '| `/proxy reset` | 清除代理地址 |',
    '',
    '- 三端共用 localStorage 中的代理地址；地址使用完整的 http/https URL',
  ].join('\n');
}

export async function handleProxyCommand(raw: string, deps: ProxyCommandDeps): Promise<boolean> {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  if (parts[0]?.toLowerCase() !== '/proxy') return false;
  const sub = parts[1];

  if (!sub || sub.toLowerCase() === 'status') {
    const current = loadWebProxyOverride();
    await deps.renderMessage([
      '🌐 **当前远程 URL 代理**',
      '',
      current ? `- 当前地址：\`${current}\`` : '- 尚未指定代理地址',
      '',
      '- 设置：`/proxy <url>`　·　清除：`/proxy reset`',
    ].join('\n'));
    return true;
  }

  if (sub.toLowerCase() === 'reset') {
    if (parts.length !== 2) {
      await deps.renderMessage('用法：`/proxy reset`');
      return true;
    }
    clearWebProxyOverride();
    await deps.renderMessage('✅ 已清除远程代理地址。');
    return true;
  }

  if (parts.length !== 2) {
    await deps.renderMessage('❌ 代理地址不能包含空格。\n\n用法：`/proxy <url>`');
    return true;
  }

  try {
    const normalized = saveWebProxyOverride(sub);
    await deps.renderMessage(
      `✅ **远程代理已设置**：\`${normalized}\`\n\n` +
      '- 已保存到 localStorage，纯 Web、Windows 和 Android 共用。\n' +
      '- 普通业务请求与 LLM 请求统一使用该代理地址。\n' +
      '- 清除：`/proxy reset`',
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await deps.renderMessage(`❌ 设置失败：${message}\n\n${usage()}`);
  }
  return true;
}
