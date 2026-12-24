/**
 * /proxy 命令 —— 设置 / 查看 / 清除纯 Web 代理地址。
 * @module application/assistant/ProxyCommand
 *
 * ⚠️ 同 /llm：必须在 CommandHandler 的 toLowerCase() 之前用原始串拦截，
 * 否则 URL 的路径大小写会被破坏。命令自行完成渲染 + 存历史（见 LLMCommand）。
 *
 * 用法:
 *   /proxy                 查看当前代理
 *   /proxy status          查看当前代理
 *   /proxy <url>           设置并持久化代理（http/https）
 *   /proxy reset           清除覆盖值，回落环境默认
 *
 * 生效范围：覆盖值写入 localStorage（用户数据，一直生效）；随后立即
 * installLLMProxy(<url>) 让「当前功能助手页」的 LLM 请求即时切换。其它页面
 * （对话页 / 各业务页）在下次进入时由 resolveProxyUrl() 读到覆盖值，刷新生效。
 * 在线真人对弈的 wss://api.weiqi.lol/ws/signal 不走这套代理，天然不受影响。
 * App / 桌面使用本机 HTTP 网络代理配置；纯 Web 仍保留原有 CORS 代理命令行为。
 */

import {
  loadWebProxyOverride,
  saveWebProxyOverride,
  clearWebProxyOverride,
} from '../../infrastructure/config/WebProxyOverride';
import { installLLMProxy } from '../../infrastructure/llm/LLMProxyUrl';
import { loadNetworkProxyConfig, saveNetworkProxyConfig } from '../../infrastructure/config/NetworkProxyConfig';

export interface ProxyCommandDeps {
  /** 渲染并保存到历史（复用 CommandHandler 的既有行为） */
  renderMessage: (content: string) => Promise<void>;
  openConfigureDialog?: (() => void) | undefined;
  openStatusDialog?: (() => void) | undefined;
}

/** 是否是 /proxy 命令（主命令匹配，大小写不敏感） */
export function isProxyCommand(raw: string): boolean {
  return raw.trim().split(/\s+/)[0]?.toLowerCase() === '/proxy';
}

function usage(): string {
  return [
    '🌐 **Web 代理**',
    '',
    '| 命令 | 说明 |',
    '|---|---|',
    '| `/proxy` / `/proxy status` | 查看当前代理 |',
    '| `/proxy <url>` | 设置并持久化代理 |',
    '| `/proxy reset` | 清除覆盖值，回落环境默认 |',
    '',
    '- CORS 跨站访问代理；地址使用完整的 http/https URL',
  ].join('\n');
}

/** 处理 /proxy。返回 true 表示已消费该命令。 */
export async function handleProxyCommand(raw: string, deps: ProxyCommandDeps): Promise<boolean> {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  const main = parts[0]?.toLowerCase();
  if (main !== '/proxy') return false;

  // 非纯 Web 环境按不存在该命令处理，不提示，也不修改代理。
  const isApp = typeof navigator !== 'undefined' && navigator.userAgent.includes('WeiqiApp');
  const isDesktop = typeof window !== 'undefined' &&
    !!(window as Window & { electronAPI?: { isDesktop?: boolean } }).electronAPI?.isDesktop;
  if (isApp || isDesktop) {
    const sub = parts[1]?.toLowerCase();
    if (sub === 'configure') {
      if (parts.length !== 2 || !deps.openConfigureDialog) {
        await deps.renderMessage('当前环境无法打开网络代理配置弹层。');
        return true;
      }
      deps.openConfigureDialog();
      return true;
    }
    const config = loadNetworkProxyConfig();
    if (!sub || sub === 'status') {
      if (deps.openStatusDialog) {
        deps.openStatusDialog();
        return true;
      }
      await deps.renderMessage([
        '🌐 **本机网络代理状态**',
        '',
        config.enabled ? '- 状态：🟢 已启用（HTTP 代理）' : '- 状态：⚪ 已关闭（系统默认）',
        config.host && config.port ? '- 服务器：' + config.host + ':' + config.port : '- 服务器：未配置',
        config.username ? '- 用户名：' + config.username : '- 认证：未配置用户名',
        '',
        '- 配置：/proxy configure',
        '- 启用：/proxy on　·　关闭：/proxy off',
        '- 代理支持转发 HTTP 和 HTTPS 网站请求。',
      ].join('\n'));
      return true;
    }
    if (sub === 'off' || sub === 'on') {
      if (parts.length !== 2) {
        await deps.renderMessage('用法：/proxy on|off');
        return true;
      }
      if (sub === 'on' && (!config.host || !config.port)) {
        await deps.renderMessage('尚未配置代理服务器，请先执行 /proxy configure。');
        return true;
      }
      try {
        saveNetworkProxyConfig({ ...config, enabled: sub === 'on' });
        await deps.renderMessage(sub === 'on'
          ? '✅ 本机 HTTP 代理已启用，后续网络请求将通过代理服务器访问。'
          : '✅ 本机 HTTP 代理已关闭，网络请求恢复系统默认设置。');
      } catch (error) {
        await deps.renderMessage('❌ 保存代理设置失败：' + (error instanceof Error ? error.message : String(error)));
      }
      return true;
    }
    await deps.renderMessage('用法：/proxy configure、/proxy status、/proxy on、/proxy off');
    return true;
  }

  const sub = parts[1];

  // /proxy 或 /proxy status：查看
  if (!sub || sub.toLowerCase() === 'status') {
    const cur = loadWebProxyOverride();
    const text = [
      '🌐 **当前 Web 代理**',
      '',
      cur
        ? `- 用户覆盖值：\`${cur}\`（/proxy 设置，一直生效）`
        : '- 未设置覆盖值，使用环境默认代理',
      '',
      '- 设置：`/proxy <url>`　·　清除：`/proxy reset`',
    ].join('\n');
    await deps.renderMessage(text);
    return true;
  }

  // /proxy reset：用户主动清空
  if (sub.toLowerCase() === 'reset') {
    clearWebProxyOverride();
    await deps.renderMessage(
      '✅ 已清除代理覆盖值，回落环境默认代理。\n\n' +
      '当前页 LLM 仍沿用刚才的代理直到刷新；刷新后所有页面统一回落。',
    );
    return true;
  }

  // /proxy <url>：设置（sub 本身即 URL，保留原始大小写，绝不 toLowerCase）
  if (parts.length > 2) {
    await deps.renderMessage('❌ 代理地址不能包含空格。\n\n用法：`/proxy <url>`');
    return true;
  }
  try {
    const normalized = saveWebProxyOverride(sub);
    // 当前功能助手页的 LLM 请求即时切换（注册表幂等：后登记覆盖先登记）。
    installLLMProxy(normalized);
    await deps.renderMessage(
      `✅ **代理已设置**：\`${normalized}\`\n\n` +
      '- 已持久化到 localStorage，之后一直生效（除在线真人对弈外都走它）\n' +
      '- 当前功能助手页 LLM 已立即切换；对话页 / 业务页刷新后生效\n' +
      '- 需要回落：`/proxy reset`',
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await deps.renderMessage(`❌ 设置失败：${message}\n\n${usage()}`);
  }
  return true;
}
