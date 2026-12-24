/**
 * 原生 App / Desktop HTTP 网络代理配置弹层。
 */
import {
  loadNetworkProxyConfig,
  saveNetworkProxyConfig,
} from '../../../../../infrastructure/config/NetworkProxyConfig';

export class NetworkProxyConfigureDialog {
  private dialog: HTMLDialogElement | null = null;

  showStatus(): void {
    const config = loadNetworkProxyConfig();
    const dialog = document.createElement('dialog');
    dialog.className = 'llm-config-dialog';
    const enabled = config.enabled && !!config.host && !!config.port;
    const authConfigured = !!(config.username || config.password);
    dialog.innerHTML = [
      '<form class="llm-config-form" method="dialog">',
      '<header class="llm-config-header"><div><h2>网络代理状态</h2><p>' + (enabled ? '代理配置已启用' : '代理当前未启用') + '</p></div><button type="button" class="llm-config-close" aria-label="关闭">×</button></header>',
      '<div class="llm-config-fields">',
      '<p class="llm-config-field"><strong>运行状态：</strong>' + (enabled ? '🟢 已启用' : '⚪ 已关闭') + '</p>',
      '<p class="llm-config-field"><strong>代理服务器：</strong>' + (config.host && config.port ? this.escapeHtml(config.host) + ':' + config.port : '未配置') + '</p>',
      '<p class="llm-config-field"><strong>代理认证：</strong>' + (authConfigured ? '已配置凭据' : '未配置') + '</p>',
      '<small>这里只显示本机配置和启用状态，不代表代理服务器的网络连通性检测。密码不会显示。</small>',
      '</div><footer class="llm-config-actions"><button type="button" class="llm-config-cancel">关闭</button><button type="button" class="llm-config-save">修改配置</button></footer></form>',
    ].join('');
    const close = () => { dialog.close(); dialog.remove(); };
    dialog.querySelector('.llm-config-close')!.addEventListener('click', close);
    dialog.querySelector('.llm-config-cancel')!.addEventListener('click', close);
    dialog.querySelector('.llm-config-save')!.addEventListener('click', () => { close(); this.open(); });
    dialog.addEventListener('click', (event) => { if (event.target === dialog) close(); });
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
  }

  private escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] || char);
  }
  open(): void {
    if (this.dialog?.isConnected) {
      if (!this.dialog.open) this.dialog.showModal();
      return;
    }

    const current = loadNetworkProxyConfig();
    const dialog = document.createElement('dialog');
    dialog.className = 'llm-config-dialog';
    dialog.innerHTML = `
      <form class="llm-config-form" novalidate>
        <header class="llm-config-header">
          <div>
            <h2>配置网络代理</h2>
            <p>使用 HTTP 代理访问 HTTP 和 HTTPS 网站</p>
            <small>HTTPS 网站通过 CONNECT 隧道转发，网站通信仍保持 HTTPS 加密。</small>
          </div>
          <button type="button" class="llm-config-close" aria-label="关闭">×</button>
        </header>
        <div class="llm-config-fields">
          <p class="llm-config-field">
            <small>保存后立即启用代理。App / Windows 桌面端的外部网络请求通过此代理转发；本地资源服务保持直连。</small>
          </p>
          <label class="llm-config-field">
            <span>代理服务器地址 <em>必填</em></span>
            <input name="host" type="text" autocomplete="off" required placeholder="例如：127.0.0.1">
          </label>
          <label class="llm-config-field">
            <span>端口 <em>必填</em></span>
            <input name="port" type="number" min="1" max="65535" required placeholder="8080">
          </label>
          <label class="llm-config-field">
            <span>用户名</span>
            <input name="username" type="text" autocomplete="username" placeholder="可选">
          </label>
          <label class="llm-config-field">
            <span>密码</span>
            <input name="password" type="password" autocomplete="current-password" placeholder="可选">
            <small>用户名和密码用于代理服务器认证。配置保存在本机应用文件中，不加密，也不会写入聊天记录或日志。</small>
          </label>
        </div>
        <div class="llm-config-error" role="alert" aria-live="polite"></div>
        <footer class="llm-config-actions">
          <button type="button" class="llm-config-cancel">取消</button>
          <button type="submit" class="llm-config-save">保存并启用</button>
        </footer>
      </form>`;

    const form = dialog.querySelector('form')!;
    const hostInput = form.elements.namedItem('host') as HTMLInputElement;
    const portInput = form.elements.namedItem('port') as HTMLInputElement;
    const usernameInput = form.elements.namedItem('username') as HTMLInputElement;
    const passwordInput = form.elements.namedItem('password') as HTMLInputElement;
    const error = dialog.querySelector<HTMLElement>('.llm-config-error')!;

    hostInput.value = current.host;
    portInput.value = String(current.port);
    usernameInput.value = current.username;
    passwordInput.value = current.password;

    const close = () => {
      dialog.close();
      dialog.remove();
      if (this.dialog === dialog) this.dialog = null;
    };
    dialog.querySelector('.llm-config-close')!.addEventListener('click', close);
    dialog.querySelector('.llm-config-cancel')!.addEventListener('click', close);
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) close();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (this.dialog === dialog) this.dialog = null;
    }, { once: true });

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      error.textContent = '';
      const host = hostInput.value.trim();
      const port = Number(portInput.value);
      const validHost = /^[a-zA-Z0-9.-]+$/.test(host) || /^[0-9a-fA-F:]+$/.test(host);
      if (!host || !validHost) {
        error.textContent = '请填写有效的代理服务器地址，不要包含协议前缀或路径。';
        hostInput.focus();
        return;
      }
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        error.textContent = '端口必须是 1～65535 之间的整数。';
        portInput.focus();
        return;
      }
      try {
        saveNetworkProxyConfig({
          enabled: true,
          host,
          port,
          username: usernameInput.value.trim(),
          password: passwordInput.value,
        });
        close();
        this.showStatus();
      } catch (cause) {
        error.textContent = '保存失败：' + (cause instanceof Error ? cause.message : String(cause));
      }
    });

    document.body.append(dialog);
    this.dialog = dialog;
    dialog.showModal();
    hostInput.focus();
  }
}
