/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LLMConfigureDialog } from '../LLMConfigureDialog';
import {
  loadApiKey, loadLLMConfig, saveLLMCredentials,
} from '../../../../../../infrastructure/llm/LLMCredentialStore';
import { WebToast } from '../../../components/Toast';

describe('LLMConfigureDialog', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true, value: function (this: HTMLDialogElement) { this.open = true; },
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true, value: function (this: HTMLDialogElement) {
        this.open = false;
        this.dispatchEvent(new Event('close'));
      },
    });
    vi.spyOn(WebToast.prototype, 'success').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (HTMLDialogElement.prototype as any).showModal;
    delete (HTMLDialogElement.prototype as any).close;
    document.body.innerHTML = '';
    localStorage.clear();
  });

  it('展示 Base URL、API Key、Model 及清晰的填写说明', () => {
    new LLMConfigureDialog().open();
    const dialog = document.querySelector<HTMLDialogElement>('.llm-config-dialog')!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain('Base URL');
    expect(dialog.textContent).toContain('API Key');
    expect(dialog.textContent).toContain('Model');
    expect(dialog.textContent).toContain('OpenAI 兼容接口');
    expect(dialog.textContent).toContain('不是模型的中文名称');
    expect(dialog.querySelector<HTMLInputElement>('input[name="apiKey"]')?.type).toBe('password');
  });

  it('编辑已有配置时不回显密钥，留空保持原密钥并保留其它运行参数', () => {
    const originalKey = 'sk-EXISTING_SECRET_123456789';
    saveLLMCredentials('https://old.example/v1', originalKey, 'old-model', 120000, 8192, false);
    new LLMConfigureDialog().open();

    const dialog = document.querySelector<HTMLDialogElement>('.llm-config-dialog')!;
    const base = dialog.querySelector<HTMLInputElement>('input[name="baseUrl"]')!;
    const key = dialog.querySelector<HTMLInputElement>('input[name="apiKey"]')!;
    const model = dialog.querySelector<HTMLInputElement>('input[name="model"]')!;
    expect(base.value).toBe('https://old.example/v1');
    expect(model.value).toBe('old-model');
    expect(key.value).toBe('');
    expect(dialog.textContent).not.toContain(originalKey);

    base.value = 'https://new.example/v1';
    model.value = 'new-model';
    dialog.querySelector<HTMLFormElement>('form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );

    expect(loadLLMConfig()?.baseUrl).toBe('https://new.example/v1');
    expect(loadLLMConfig()?.model).toBe('new-model');
    expect(loadLLMConfig()?.timeoutMs).toBe(120000);
    expect(loadLLMConfig()?.maxTokens).toBe(8192);
    expect(loadLLMConfig()?.disableThinking).toBe(false);
    expect(loadApiKey()).toBe(originalKey);
    expect(WebToast.prototype.success).toHaveBeenCalledWith('LLM 配置已保存并启用');
  });

  it('保存成功后触发回调，以便展示 LLM status 入口', () => {
    const onSaved = vi.fn();
    new LLMConfigureDialog(onSaved).open();
    const dialog = document.querySelector<HTMLDialogElement>('.llm-config-dialog')!;
    dialog.querySelector<HTMLInputElement>('input[name="baseUrl"]')!.value = 'https://api.example/v1';
    dialog.querySelector<HTMLInputElement>('input[name="apiKey"]')!.value = 'sk-test-key';
    dialog.querySelector<HTMLInputElement>('input[name="model"]')!.value = 'model-id';
    dialog.querySelector<HTMLFormElement>('form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('未填写 API Key 时阻止保存并显示明确错误', () => {
    new LLMConfigureDialog().open();
    const dialog = document.querySelector<HTMLDialogElement>('.llm-config-dialog')!;
    dialog.querySelector<HTMLInputElement>('input[name="baseUrl"]')!.value = 'https://api.example/v1';
    dialog.querySelector<HTMLInputElement>('input[name="model"]')!.value = 'model-id';
    dialog.querySelector<HTMLFormElement>('form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    expect(dialog.querySelector('.llm-config-error')?.textContent).toContain('请填写 API Key');
    expect(loadLLMConfig()).toBeNull();
  });
});
