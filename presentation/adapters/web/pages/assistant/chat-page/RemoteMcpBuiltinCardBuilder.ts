import type { KvService } from '../../../../../../application/skill/kv/KvService';
import {
  loadRemoteMcpConfig, saveRemoteMcpConfig,
} from '../../../../../../application/plugin/RemoteMcpConfig';
import {
  REMOTE_MCP_TOKEN_KEY, type RemoteMcpToolKitProvider,
} from '../../../../../../infrastructure/mcp/RemoteMcpToolKitProvider';

export interface RemoteMcpBuiltinCardDeps {
  kv?: Pick<KvService, 'readRaw' | 'put' | 'remove'> | undefined;
  provider?: Pick<RemoteMcpToolKitProvider, 'testConnection' | 'dispose'> | undefined;
  isCurrentSequence(sequence: number): boolean;
  sequence: number;
  isRemoteAvailable(): boolean;
  refreshRemoteAvailability(updateRoleUi?: boolean): Promise<void>;
}

/** 构建宿主内置远程 MCP 配置卡片；Token 仅保存在本地 secrets 域。 */
export function buildRemoteMcpBuiltinCard(deps: RemoteMcpBuiltinCardDeps): HTMLElement {
  const { kv, provider, sequence, isCurrentSequence, isRemoteAvailable, refreshRemoteAvailability } = deps;
  const config = loadRemoteMcpConfig();
  const card = document.createElement('section');
  card.className = 'plugin-card';
  card.style.cssText = 'padding:14px;border:1px solid #e5e3ef;border-radius:10px;background:#fff;';
  const heading = document.createElement('div');
  heading.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;';
  const title = document.createElement('strong');
  title.textContent = '🌐 远程';
  const state = document.createElement('span');
  state.style.cssText = 'font-size:12px;color:#777;';
  state.textContent = config.enabled ? '已启用' : '已禁用';
  heading.append(title, state);
  card.appendChild(heading);
  const description = document.createElement('p');
  description.textContent = '连接用户配置的 MCP 服务，将远程服务提供的工具接入对话。';
  description.style.cssText = 'margin:8px 0 12px;color:#777;font-size:12px;line-height:1.6;';
  card.appendChild(description);

  const field = (labelText: string, type: string, value: string, placeholder: string): HTMLInputElement => {
    const label = document.createElement('label');
    label.textContent = labelText;
    label.style.cssText = 'display:block;margin:10px 0 5px;font-size:12px;color:#555;';
    card.appendChild(label);
    const input = document.createElement('input');
    input.type = type;
    input.value = value;
    input.placeholder = placeholder;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.style.cssText = 'width:100%;box-sizing:border-box;padding:9px 10px;border:1px solid #d9d6f5;border-radius:8px;font:13px monospace;color:#333;background:#fff;';
    card.appendChild(input);
    return input;
  };
  const endpoint = field('MCP 服务地址', 'url', config.endpoint, 'https://example.com/mcp');
  const token = field('Access Token', 'password', '', '留空则沿用已保存的 Token');
  const tokenStatus = document.createElement('p');
  tokenStatus.style.cssText = 'margin:6px 0;color:#888;font-size:11px;';
  tokenStatus.textContent = '正在读取凭据状态…';
  card.appendChild(tokenStatus);
  if (kv) {
    void kv.readRaw('secrets', REMOTE_MCP_TOKEN_KEY).then((value) => {
      if (!tokenStatus.isConnected || !isCurrentSequence(sequence)) return;
      tokenStatus.textContent = typeof value === 'string' && value.trim()
        ? 'Access Token 已保存（不会回显）。' : '尚未配置 Access Token。';
    }).catch(() => { tokenStatus.textContent = '读取凭据状态失败。'; });
  }
  const security = document.createElement('p');
  security.textContent = '服务地址保存在本地配置；Access Token 保存在 secrets 域，不回显，也不会进入模型上下文或聊天记录。';
  security.style.cssText = 'margin:8px 0;color:#8a6d00;font-size:11px;line-height:1.5;';
  card.appendChild(security);
  const feedback = document.createElement('p');
  feedback.style.cssText = 'min-height:18px;margin:8px 0 0;font-size:12px;line-height:1.5;color:#555;overflow-wrap:anywhere;';
  card.appendChild(feedback);

  const actions = document.createElement('div');
  actions.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:12px;';
  card.appendChild(actions);
  const makeButton = (label: string, primary = false): HTMLButtonElement => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.style.cssText = primary
      ? 'padding:8px 12px;border:0;border-radius:7px;background:#5b4b9e;color:#fff;font-size:12px;cursor:pointer;'
      : 'padding:8px 12px;border:1px solid #ddd;border-radius:7px;background:#fff;color:#555;font-size:12px;cursor:pointer;';
    actions.appendChild(button);
    return button;
  };
  const saveButton = makeButton('测试连接并保存', true);
  const toggleButton = makeButton(config.enabled ? '禁用' : '启用');
  const clearButton = makeButton('清除凭据');
  clearButton.hidden = true;
  if (kv) void kv.readRaw('secrets', REMOTE_MCP_TOKEN_KEY).then((value) => {
    clearButton.hidden = !(typeof value === 'string' && value.trim());
  });

  const saveConnection = async (enable: boolean): Promise<void> => {
    if (!kv || !provider) throw new Error('宿主存储或 MCP 客户端尚未就绪');
    const url = endpoint.value.trim();
    const entered = token.value.trim();
    const saved = await kv.readRaw('secrets', REMOTE_MCP_TOKEN_KEY);
    const accessToken = entered || (typeof saved === 'string' ? saved.trim() : '');
    if (!url) throw new Error('请填写 MCP 服务地址');
    if (!accessToken) throw new Error('请填写 Access Token');
    feedback.textContent = '正在测试 MCP 连接…';
    const tools = await provider.testConnection(url, accessToken);
    if (tools.length === 0) throw new Error('连接成功，但服务端没有提供工具');
    if (entered) {
      const stored = await kv.put('secrets', REMOTE_MCP_TOKEN_KEY, entered);
      if (!stored.ok) throw new Error(stored.reason ?? 'Token 保存失败');
    }
    saveRemoteMcpConfig({ endpoint: url, enabled: enable });
    token.value = '';
    feedback.textContent = `连接成功，发现 ${tools.length} 个工具：${tools.slice(0, 8).join('、')}${tools.length > 8 ? '…' : ''}`;
    await refreshRemoteAvailability(true);
    if (isRemoteAvailable()) state.textContent = '已启用 · 已连接';
    else state.textContent = enable ? '连接未就绪' : '已禁用';
    toggleButton.textContent = enable ? '禁用' : '启用';
  };
  saveButton.addEventListener('click', () => {
    saveButton.disabled = true;
    void saveConnection(config.enabled).catch((error: unknown) => {
      feedback.textContent = error instanceof Error ? error.message : String(error);
    }).finally(() => { saveButton.disabled = false; });
  });
  toggleButton.addEventListener('click', () => {
    toggleButton.disabled = true;
    if (config.enabled) {
      try {
        saveRemoteMcpConfig({ endpoint: endpoint.value.trim() || config.endpoint, enabled: false });
        void provider?.dispose();
        void refreshRemoteAvailability(true).then(() => {
          state.textContent = '已禁用';
          toggleButton.textContent = '启用';
          feedback.textContent = '远程插件已禁用，LLM 不再接收远程工具。';
        });
      } catch (error) {
        feedback.textContent = error instanceof Error ? error.message : String(error);
      } finally {
        toggleButton.disabled = false;
      }
    } else {
      void saveConnection(true).catch((error: unknown) => {
        feedback.textContent = error instanceof Error ? error.message : String(error);
      }).finally(() => { toggleButton.disabled = false; });
    }
  });
  clearButton.addEventListener('click', () => {
    if (!kv) return;
    clearButton.disabled = true;
    void kv.remove('secrets', REMOTE_MCP_TOKEN_KEY).then(() => {
      saveRemoteMcpConfig({ endpoint: endpoint.value.trim(), enabled: false });
      void provider?.dispose();
      token.value = '';
      tokenStatus.textContent = '尚未配置 Access Token。';
      clearButton.hidden = true;
      state.textContent = '已禁用';
      toggleButton.textContent = '启用';
      feedback.textContent = '已清除凭据并禁用远程插件。';
      return refreshRemoteAvailability(true);
    }).catch((error: unknown) => {
      feedback.textContent = error instanceof Error ? error.message : String(error);
    }).finally(() => { clearButton.disabled = false; });
  });
  return card;
}
