import type { KvService } from '../../../../../../application/skill/kv/KvService';
import type { GitHubToolKitProvider } from '../../../../../../infrastructure/github/GitHubToolKitProvider';
import {
  GITHUB_TOKEN_KEY, loadGitHubPluginConfig, saveGitHubPluginConfig,
} from '../../../../../../infrastructure/github/GitHubToolKitProvider';

export interface GitHubBuiltinCardDeps {
  kv?: Pick<KvService, 'readRaw' | 'put' | 'remove'> | undefined;
  provider?: Pick<GitHubToolKitProvider, 'testConnection'> | undefined;
}

/** 构建宿主内置 GitHub 插件配置卡片；凭据只保存在本地 secrets 域。 */
export function buildGitHubBuiltinCard(deps: GitHubBuiltinCardDeps): HTMLElement {
  const { kv, provider } = deps;
  const config = loadGitHubPluginConfig();
  const card = document.createElement('section');
  card.className = 'plugin-card';
  card.style.cssText = 'padding:14px;border:1px solid #e5e3ef;border-radius:10px;background:#fff;';
  const heading = document.createElement('div');
  heading.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;';
  const title = document.createElement('strong');
  title.textContent = '🐙 GitHub';
  const state = document.createElement('span');
  state.style.cssText = 'font-size:12px;color:#777;';
  state.textContent = config.enabled ? '已启用' : '默认禁用';
  heading.append(title, state);
  card.appendChild(heading);

  const description = document.createElement('p');
  description.textContent = '通用 GitHub REST 在线访问能力。启用后所有角色均可通过 help(github) 使用仓库读取、列表、比较、写入和批量提交。请求由本地客户端直接访问 GitHub，不经过远程代理。';
  description.style.cssText = 'margin:8px 0 12px;color:#777;font-size:12px;line-height:1.6;';
  card.appendChild(description);

  const label = document.createElement('label');
  label.textContent = 'GitHub Fine-grained Personal Access Token';
  label.style.cssText = 'display:block;margin:10px 0 5px;font-size:12px;color:#555;';
  card.appendChild(label);
  const token = document.createElement('input');
  token.type = 'password';
  token.autocomplete = 'off';
  token.spellcheck = false;
  token.placeholder = '粘贴 GitHub Token；留空沿用已保存凭据';
  token.style.cssText = 'width:100%;box-sizing:border-box;padding:9px 10px;border:1px solid #d9d6f5;border-radius:8px;font:13px monospace;color:#333;background:#fff;';
  card.appendChild(token);

  const tokenStatus = document.createElement('p');
  tokenStatus.style.cssText = 'margin:6px 0;color:#888;font-size:11px;';
  tokenStatus.textContent = '正在读取凭据状态…';
  card.appendChild(tokenStatus);
  if (kv) {
    void kv.readRaw('secrets', GITHUB_TOKEN_KEY).then((value) => {
      if (!tokenStatus.isConnected) return;
      tokenStatus.textContent = typeof value === 'string' && value.trim()
        ? 'GitHub Token 已保存（不会回显）。'
        : '尚未配置 GitHub Token。';
    }).catch(() => { tokenStatus.textContent = '读取凭据状态失败。'; });
  }

  const security = document.createElement('p');
  security.textContent = 'Token 保存在本地 secrets 域，不进入提示词、工具参数或聊天记录。建议只授予需要的仓库权限；本地凭据存储不等同于硬件级密钥库。';
  security.style.cssText = 'margin:8px 0;color:#8a6d00;font-size:11px;line-height:1.5;';
  card.appendChild(security);
  const feedback = document.createElement('p');
  feedback.style.cssText = 'min-height:18px;margin:8px 0 0;font-size:12px;line-height:1.5;color:#555;overflow-wrap:anywhere;';
  card.appendChild(feedback);

  const actions = document.createElement('div');
  actions.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:12px;';
  card.appendChild(actions);
  const makeButton = (text: string, primary = false): HTMLButtonElement => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.style.cssText = primary
      ? 'padding:8px 12px;border:0;border-radius:7px;background:#5b4b9e;color:#fff;font-size:12px;cursor:pointer;'
      : 'padding:8px 12px;border:1px solid #ddd;border-radius:7px;background:#fff;color:#555;font-size:12px;cursor:pointer;';
    actions.appendChild(button);
    return button;
  };
  const enableButton = makeButton(config.enabled ? '重新测试并启用' : '测试连接并启用', true);
  const toggleButton = makeButton(config.enabled ? '禁用' : '启用');
  const clearButton = makeButton('清除凭据');
  clearButton.hidden = true;
  if (kv) void kv.readRaw('secrets', GITHUB_TOKEN_KEY).then((value) => {
    clearButton.hidden = !(typeof value === 'string' && value.trim());
  });

  const enable = async (): Promise<void> => {
    if (!kv || !provider) throw new Error('本地凭据存储或 GitHub 插件尚未就绪');
    const entered = token.value.trim();
    const saved = await kv.readRaw('secrets', GITHUB_TOKEN_KEY);
    const accessToken = entered || (typeof saved === 'string' ? saved.trim() : '');
    if (!accessToken) throw new Error('请填写 GitHub Token');
    feedback.textContent = '正在直连 GitHub 验证凭据…';
    const login = await provider.testConnection(accessToken);
    if (entered) {
      const stored = await kv.put('secrets', GITHUB_TOKEN_KEY, entered);
      if (!stored.ok) throw new Error(stored.reason ?? 'GitHub Token 保存失败');
    }
    saveGitHubPluginConfig({ enabled: true });
    token.value = '';
    state.textContent = '已启用 · @' + login;
    toggleButton.textContent = '禁用';
    feedback.textContent = 'GitHub 连接成功。所有角色现在都可以调用 help(github)。';
    clearButton.hidden = false;
  };

  enableButton.addEventListener('click', () => {
    enableButton.disabled = true;
    void enable().catch((error: unknown) => {
      feedback.textContent = error instanceof Error ? error.message : String(error);
    }).finally(() => { enableButton.disabled = false; });
  });
  toggleButton.addEventListener('click', () => {
    toggleButton.disabled = true;
    try {
      if (loadGitHubPluginConfig().enabled) {
        saveGitHubPluginConfig({ enabled: false });
        state.textContent = '已禁用';
        toggleButton.textContent = '启用';
        feedback.textContent = 'GitHub 插件已禁用，所有角色不再加载 GitHub 工具。凭据保留。';
      } else {
        void enable().catch((error: unknown) => {
          feedback.textContent = error instanceof Error ? error.message : String(error);
        }).finally(() => { toggleButton.disabled = false; });
        return;
      }
    } catch (error) {
      feedback.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      toggleButton.disabled = false;
    }
  });
  clearButton.addEventListener('click', () => {
    if (!kv) return;
    clearButton.disabled = true;
    void kv.remove('secrets', GITHUB_TOKEN_KEY).then(() => {
      saveGitHubPluginConfig({ enabled: false });
      token.value = '';
      tokenStatus.textContent = '尚未配置 GitHub Token。';
      clearButton.hidden = true;
      state.textContent = '已禁用';
      toggleButton.textContent = '启用';
      feedback.textContent = '已清除 GitHub Token 并禁用插件。';
    }).catch((error: unknown) => {
      feedback.textContent = error instanceof Error ? error.message : String(error);
    }).finally(() => { clearButton.disabled = false; });
  });
  return card;
}
