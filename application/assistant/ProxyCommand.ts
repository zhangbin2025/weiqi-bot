/**
 * /proxy 命令 —— 统一开关、设置和查看远程 URL 代理地址。
 * 配置写入 localStorage，纯 Web、Windows 和 Android 共用。
 * on/off 只切换启用开关，不清除用户已保存的代理地址。
 */
import {
  isWebProxyOverrideEnabled,
  setWebProxyOverrideEnabled,
  loadWebProxyOverride,
  saveWebProxyOverride,
} from '../../infrastructure/config/WebProxyOverride';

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
    '| `/proxy <url>` | 设置并持久化代理（自动启用） |',
    '| `/proxy on` | 启用已保存的代理地址 |',
    '| `/proxy off` | 临时停用代理，保留已保存地址 |',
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
    const enabled = isWebProxyOverrideEnabled();
    await deps.renderMessage([
      '🌐 **当前远程 URL 代理**',
      '',
      `- 状态：${enabled ? '🟢 已启用' : '⚪ 已停用（地址已保留）'}`,
      current ? `- 当前地址：\`${current}\`` : '- 尚未指定代理地址',
      '',
      '- 启用：`/proxy on`　·　停用：`/proxy off`　·　设置：`/proxy <url>`',
    ].join('\n'));
    return true;
  }

  const action = sub.toLowerCase();
  if (action === 'on' || action === 'off') {
    if (parts.length !== 2) {
      await deps.renderMessage(`用法：\`/proxy ${action}\``);
      return true;
    }
    const enabled = action === 'on';
    setWebProxyOverrideEnabled(enabled);
    const current = loadWebProxyOverride();
    await deps.renderMessage(
      enabled
        ? current
          ? `✅ 已启用远程 URL 代理：\`${current}\``
          : '✅ 已启用远程 URL 代理；尚未设置代理地址，请使用 `/proxy <url>` 设置。'
        : current
          ? `✅ 已停用远程 URL 代理，已保存地址 \`${current}\` 仍保留；使用 \`/proxy on\` 恢复。`
          : '✅ 已停用远程 URL 代理（当前没有已保存的代理地址）。',
    );
    return true;
  }

  if (parts.length !== 2) {
    await deps.renderMessage('❌ 代理地址不能包含空格。\n\n用法：`/proxy <url>` 或 `/proxy on|off`');
    return true;
  }

  try {
    const normalized = saveWebProxyOverride(sub);
    setWebProxyOverrideEnabled(true);
    await deps.renderMessage(
      `✅ **远程代理已设置并启用**：\`${normalized}\`\n\n` +
      '- 已保存到 localStorage，纯 Web、Windows 和 Android 共用。\n' +
      '- 普通业务请求与 LLM 请求统一使用该代理地址。\n' +
      '- 停用：`/proxy off`（保留地址）　·　启用：`/proxy on`',
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await deps.renderMessage(`❌ 设置失败：${message}\n\n${usage()}`);
  }
  return true;
}
