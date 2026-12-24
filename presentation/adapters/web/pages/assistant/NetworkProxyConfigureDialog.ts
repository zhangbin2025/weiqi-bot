/**
 * 原生 App / Desktop HTTP 网络代理配置弹层。
 */
import {
  loadNetworkProxyConfig,
  saveNetworkProxyConfig,
} from '../../../../../infrastructure/config/NetworkProxyConfig';
import { WebToast } from '../../components/Toast';

export class NetworkProxyConfigureDialog {
  private dialog: HTMLDialogElement | null = null;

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
          <label class="llm-config-field">
            <span><input name="enabled" type="checkbox" style="width:auto;margin-right:8px">启用代理</span>
            <small>启用后，App / Windows 桌面端的外部网络请求通过此代理转发；本地资源服务保持直连。</small>
          </label>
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
          <button type="submit" class="llm-config-save">保存并应用</button>
        </footer>
      </form>`;

    const form = dialog.querySelector('form')!;
    const enabledInput = form.elements.namedItem('enabled') as HTMLInputElement;
    const hostInput = form.elements.namedItem('host') as HTMLInputElement;
    const portInput = form.elements.namedItem('port') as HTMLInputElement;
    const usernameInput = form.elements.namedItem('username') as HTMLInputElement;
    const passwordInput = form.elements.namedItem('password') as HTMLInputElement;
    const error = dialog.querySelector<HTMLElement>('.llm-config-error')!;

    enabledInput.checked = current.enabled;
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
          enabled: enabledInput.checked,
          host,
          port,
          username: usernameInput.value.trim(),
          password: passwordInput.value,
        });
        close();
        new WebToast().success('网络代理配置已保存并应用');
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
