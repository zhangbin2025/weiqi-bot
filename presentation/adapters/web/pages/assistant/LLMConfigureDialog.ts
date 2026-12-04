/**
 * LLM 接入配置弹层
 *
 * API Key 只在输入框中短暂存在，绝不写入聊天历史；持久化继续复用凭据存储。
 */
import {
  loadLLMConfig,
  loadApiKey,
  saveLLMCredentials,
  normalizeBaseUrl,
  DEFAULT_LLM_TIMEOUT_MS,
  DEFAULT_LLM_MAX_TOKENS,
  normalizeDisableThinking,
} from '../../../../../infrastructure/llm/LLMCredentialStore';
import { WebToast } from '../../components/Toast';

export class LLMConfigureDialog {
  private dialog: HTMLDialogElement | null = null;

  constructor(private readonly onSaved?: () => void) {}

  open(): void {
    if (this.dialog?.isConnected) {
      if (!this.dialog.open) this.dialog.showModal();
      return;
    }

    const current = loadLLMConfig();
    const existingKey = current ? loadApiKey() : null;
    const dialog = document.createElement('dialog');
    dialog.className = 'llm-config-dialog';
    dialog.innerHTML = `
      <form class="llm-config-form" novalidate>
        <header class="llm-config-header">
          <div>
            <h2>配置 LLM</h2>
            <p>填写模型服务商提供的 OpenAI 兼容接口信息</p>
          </div>
          <button type="button" class="llm-config-close" aria-label="关闭">×</button>
        </header>
        <div class="llm-config-fields">
          <label class="llm-config-field">
            <span>Base URL <em>必填</em></span>
            <input name="baseUrl" type="url" autocomplete="url" required
              placeholder="https://api.example.com/v1">
            <small>模型服务商提供的 API 根地址。通常以 /v1 结尾，不要填写完整的 chat/completions 路径。</small>
          </label>
          <label class="llm-config-field">
            <span>API Key <em>必填</em></span>
            <input name="apiKey" type="password" autocomplete="new-password"
              placeholder="粘贴服务商提供的 API Key">
            <small class="llm-config-key-hint"></small>
            <small>密钥仅用于请求模型服务，保存在当前设备的本地配置中，不会写入聊天记录。此本地保护不等同于密码学级别的密钥保管。</small>
          </label>
          <label class="llm-config-field">
            <span>Model <em>必填</em></span>
            <input name="model" type="text" autocomplete="off" required
              placeholder="例如：gpt-4o-mini、qwen-plus、tc-code-latest">
            <small>填写服务商要求的模型 ID，不是模型的中文名称。不同服务商的模型 ID 不同，请以服务商文档为准。</small>
          </label>
        </div>
        <div class="llm-config-error" role="alert" aria-live="polite"></div>
        <footer class="llm-config-actions">
          <button type="button" class="llm-config-cancel">取消</button>
          <button type="submit" class="llm-config-save">保存并启用</button>
        </footer>
      </form>`;

    const form = dialog.querySelector('form')!;
    const baseInput = form.elements.namedItem('baseUrl') as HTMLInputElement;
    const keyInput = form.elements.namedItem('apiKey') as HTMLInputElement;
    const modelInput = form.elements.namedItem('model') as HTMLInputElement;
    const keyHint = dialog.querySelector<HTMLElement>('.llm-config-key-hint')!;
    const keyRequired = dialog.querySelector<HTMLElement>('.llm-config-field:nth-child(2) em')!;
    const error = dialog.querySelector<HTMLElement>('.llm-config-error')!;

    baseInput.value = current?.baseUrl ?? '';
    modelInput.value = current?.model ?? '';
    if (existingKey) {
      keyRequired.textContent = '可留空';
      keyHint.textContent = '当前已配置密钥（' + (current?.keyHint || '已保存') + '）。留空表示保持原密钥不变。';
      keyInput.placeholder = '已保存，留空保持不变；输入新值可替换';
    } else {
      keyHint.textContent = '尚未配置可用密钥，请填写 API Key。';
    }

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
      const baseUrl = baseInput.value.trim();
      const model = modelInput.value.trim();
      const apiKey = keyInput.value || existingKey || '';

      let parsedBaseUrl: URL | null = null;
      try { parsedBaseUrl = new URL(baseUrl); } catch { /* 由下方统一提示 */ }
      if (!parsedBaseUrl || !['http:', 'https:'].includes(parsedBaseUrl.protocol) || !parsedBaseUrl.host) {
        error.textContent = '请填写有效的 Base URL，例如 https://api.example.com/v1。';
        baseInput.focus();
        return;
      }
      if (!apiKey) {
        error.textContent = '请填写 API Key。';
        keyInput.focus();
        return;
      }
      if (!model) {
        error.textContent = '请填写 Model ID。';
        modelInput.focus();
        return;
      }

      try {
        saveLLMCredentials(
          normalizeBaseUrl(baseUrl),
          apiKey,
          model,
          current?.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS,
          current?.maxTokens ?? DEFAULT_LLM_MAX_TOKENS,
          normalizeDisableThinking(current?.disableThinking),
        );
        close();
        new WebToast().success('LLM 配置已保存并启用');
        this.onSaved?.();
      } catch (cause) {
        error.textContent = '保存失败：' + (cause instanceof Error ? cause.message : String(cause));
      }
    });

    document.body.append(dialog);
    this.dialog = dialog;
    dialog.showModal();
    baseInput.focus();
  }
}
