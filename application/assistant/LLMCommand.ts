/**
 * /llm 命令处理
 * @module application/assistant/LLMCommand
 *
 * ⚠️ 安全要点
 * 1. 必须在通用 sendMessage 流程「之前」拦截：那里一进来就把原文渲染 + 存历史，
 *    会导致 apiKey 明文落盘（IndexedDB）并可被 exportHistory 导出。
 * 2. 不能使用 CommandHandler.handleCommand 里的 `toLowerCase()`：会把 URL 路径和
 *    apiKey 全部转小写。本模块直接拿原始字符串，只对主命令做小写比较。
 *
 * 用法:
 *   /llm <baseUrl> <apiKey> <model>   配置并启用（模型必填，各家 ID 不同）
 *   /llm model <name>                 仅改模型名
 *   /llm timeout <秒>                 调整请求超时（5~300 秒）
 *   /llm maxtokens <数>               调整 token 预算（512~16384，默认 4096）
 *   /llm thinking on|off              开启/关闭推理模型的思考过程（默认关闭）
 *   /llm repairs <1-500>            插件自主决策次数（默认 100）
 *   /llm retention <1-365>           token 消耗统计保留天数（默认 30）
 *   /llm workflow-loop <正整数|off>  单循环迭代上限（默认经验值，off 不限制）
 *   /llm workflow-total <正整数|off> 累计循环上限（默认经验值，off 不限制）
 *   /llm workflow-depth <正整数|off> 控制块嵌套深度（默认经验值，off 不限制）
 *   /llm status                      查看当前配置（脱敏）
 *   /llm off                         关闭并清除凭据
 *   /llm                             显示用法
 */

import {
  saveLLMCredentials,
  loadLLMConfig,
  loadApiKey,
  clearLLMCredentials,
  maskApiKey,
  normalizeBaseUrl,
  buildChatCompletionsUrl,
  DEFAULT_LLM_MODEL,
  DEFAULT_LLM_TIMEOUT_MS,
  MIN_LLM_TIMEOUT_MS,
  MAX_LLM_TIMEOUT_MS,
  normalizeTimeoutMs,
  DEFAULT_LLM_MAX_TOKENS,
  MIN_LLM_MAX_TOKENS,
  MAX_LLM_MAX_TOKENS,
  normalizeMaxTokens,
  DEFAULT_LLM_DISABLE_THINKING,
  normalizeDisableThinking,
} from '../../infrastructure/llm/LLMCredentialStore';
import {
  DEFAULT_PLUGIN_MAX_ATTEMPTS,
  MIN_PLUGIN_MAX_ATTEMPTS,
  MAX_PLUGIN_MAX_ATTEMPTS,
  loadPluginMaxAttempts,
  savePluginMaxAttempts,
  normalizePluginMaxAttempts,
} from '../plugin/PluginConfig';
import { isLLMProxyEnabled, setLLMProxyEnabled } from '../../infrastructure/llm/LLMProxyUrl';
import {
  loadTokenRetentionDays,
  saveTokenRetentionDays,
} from '../token/TokenUsageConfig';
import {
  MIN_TOKEN_RETENTION_DAYS,
  MAX_TOKEN_RETENTION_DAYS,
} from '../token/TokenUsageTypes';
import { serializeLatestLLMTrace, getLatestLLMTrace, clearLatestLLMTrace } from '../chat/ToolLoopTraceStore';
import {
  loadWorkflowLimits,
  saveWorkflowLimit,
  type WorkflowLimitKey,
} from '../skill/WorkflowConfig';

export interface LLMCommandDeps {
  /** 渲染并保存到历史（复用 CommandHandler 的既有行为） */
  renderMessage: (content: string) => Promise<void>;
  /** 触发浏览器文件下载，不把日志正文塞进聊天历史。 */
  downloadFile?: (filename: string, content: string, mimeType: string) => void;
}

/** 是否是 /llm 命令（主命令匹配，大小写不敏感） */
export function isLLMCommand(raw: string): boolean {
  return raw.trim().split(/\s+/)[0]?.toLowerCase() === '/llm';
}

function usage(): string {
  return [
    '🤖 **LLM 接入**',
    '',
    '| 命令 | 说明 |',
    '|---|---|',
    '| `/llm <baseUrl> <apiKey> <model>` | 配置启用（模型必填） |',
    '| `/llm model <name>` | 改模型名 |',
    '| `/llm timeout <秒>` | 请求超时（默认 300s） |',
    '| `/llm maxtokens <数>` | token 预算（默认 4096） |',
    '| `/llm thinking on\\|off` | 思考开关（默认 off） |',
    '| `/llm repairs <1-500>` | 插件自主决策次数（默认 100） |',
    '| `/llm retention <1-365>` | Token 统计保留天数（默认 30） |',
    '| `/llm workflow-loop <正整数\\|off>` | 单循环迭代上限（经验值） |',
    '| `/llm workflow-total <正整数\\|off>` | 累计循环上限（经验值） |',
    '| `/llm workflow-depth <正整数\\|off>` | 控制块嵌套深度（经验值） |',
    '| `/llm proxy on\\|off\\|status` | LLM 请求代理开关（默认 on） |',
    '| `/llm status` | 查看配置 |',
    '| `/llm off` | 关闭并清除凭据 |',
    '',
    '- OpenAI 兼容端点，如 `https://api.x.com/v1`',
    '- 模型名按各家 ID 填：lkeap `tc-code-latest`、OpenAI `gpt-4o-mini`',
    '- 启用后自然语言交 LLM，`/` 命令仍本地处理',
  ].join('\n');
}

/** 已知子命令（这些命令的第二段是子命令名，不是 apiKey，不能脱敏） */
export const LLM_SUBCOMMANDS = new Set([
  'model', 'status', 'off', 'timeout', 'maxtokens', 'thinking', 'repairs', 'retention', 'trace',
  'workflow-loop', 'workflow-total', 'workflow-depth', 'proxy',
]);

/** /llm workflow-* 三个子命令 → 预算 key 与中文标签。 */
const WORKFLOW_LIMIT_COMMANDS: Record<string, { key: WorkflowLimitKey; label: string }> = {
  'workflow-loop': { key: 'maxIterationsPerLoop', label: 'Workflow 单循环迭代上限' },
  'workflow-total': { key: 'maxTotalIterations', label: 'Workflow 累计循环上限' },
  'workflow-depth': { key: 'maxNestingDepth', label: 'Workflow 控制块嵌套深度' },
};

/** 经验值 / off 的统一展示口径（status 与无参查询共用）。 */
function formatWorkflowLimit(value: number | null): string {
  return value === null ? '不限制（off）' : `${value}（经验值）`;
}

/** 把用户输入的命令渲染成脱敏版本（主命令 + 参数名，不含 apiKey 明文） */
export function redactCommand(raw: string): string {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  const isConfig =
    parts.length >= 3 &&
    parts[0]?.toLowerCase() === '/llm' &&
    !LLM_SUBCOMMANDS.has((parts[1] ?? '').toLowerCase());
  if (isConfig) {
    // 配置命令：/llm <baseUrl> <apiKey> <model>
    const model = parts[3];
    return `/llm ${parts[1]} ${maskApiKey(parts[2]!)}${model ? ` ${model}` : ''}`;
  }
  return raw.trim();
}

/** 处理 /llm。返回 true 表示已消费该命令。 */
export async function handleLLMCommand(raw: string, deps: LLMCommandDeps): Promise<boolean> {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  const main = parts[0]?.toLowerCase();
  if (main !== '/llm') return false;

  const sub = parts[1]?.toLowerCase();

  // /llm trace [clear]：日志正文只导出文件，不显示在聊天窗口。
  if (sub === 'trace') {
    const action = parts[2]?.toLowerCase();
    if (parts.length > 3 || (action && action !== 'clear')) {
      await deps.renderMessage('用法：`/llm trace` 导出最近一次执行日志；`/llm trace clear` 清除日志。');
      return true;
    }
    if (action === 'clear') {
      clearLatestLLMTrace();
      await deps.renderMessage('✅ 已清除本地 Agent 追踪日志。');
      return true;
    }
    const record = getLatestLLMTrace();
    const content = serializeLatestLLMTrace();
    if (!record || !content) {
      await deps.renderMessage('ℹ️ 暂无 Agent 执行日志。完成一次 LLM 工具任务后再执行 `/llm trace`。');
      return true;
    }
    if (!deps.downloadFile) {
      await deps.renderMessage('❌ 当前环境不支持导出文件，日志仍保存在本地。');
      return true;
    }
    const stamp = record.startedAt.replace(/[:.]/g, '-');
    deps.downloadFile(`weiqi-agent-trace-${stamp}.json`, content, 'application/json;charset=utf-8');
    await deps.renderMessage(`✅ 已导出最近一次 Agent 日志（${record.events.length} 条记录，JSON 文件）。`);
    return true;
  }

  // /llm proxy on|off|status：只控制 LLM 请求是否经过当前环境代理。
  if (sub === 'proxy') {
    const action = parts[2]?.toLowerCase() ?? 'status';
    if (parts.length > 3 || !['on', 'off', 'status'].includes(action)) {
      await deps.renderMessage('❌ 用法：`/llm proxy on|off|status`');
      return true;
    }
    if (action === 'status') {
      await deps.renderMessage(
        `ℹ️ LLM 请求代理当前${isLLMProxyEnabled() ? '已启用（走当前环境代理）' : '已关闭（直连配置的 LLM 端点）'}。\n` +
        '用法：`/llm proxy off` 直连；`/llm proxy on` 恢复代理。',
      );
      return true;
    }
    try {
      const enabled = action === 'on';
      setLLMProxyEnabled(enabled);
      await deps.renderMessage(
        `✅ LLM 请求代理已${enabled ? '开启' : '关闭'}。${enabled
          ? '后续 LLM 请求恢复经过当前环境代理。'
          : '后续 LLM 请求将直接请求配置的端点；web_fetch 和其它业务代理不受影响。'}`,
      );
    } catch (error) {
      await deps.renderMessage(`❌ 保存 LLM 代理设置失败：${error instanceof Error ? error.message : String(error)}`);
    }
    return true;
  }

  // /llm off
  if (sub === 'off') {
    clearLLMCredentials();
    await deps.renderMessage('✅ 已关闭 LLM 并清除本地凭据。后续自然语言恢复为本地意图识别。');
    return true;
  }

  // /llm status
  if (sub === 'status') {
    const config = loadLLMConfig();
    if (!config) {
      await deps.renderMessage('ℹ️ 尚未配置 LLM。使用 `/llm <baseUrl> <apiKey> <model>` 接入。');
      return true;
    }
    const usable = loadApiKey() !== null;
    const workflowLimits = loadWorkflowLimits();
    const text = [
      '🤖 **LLM 配置**',
      '',
      `- 状态：${usable ? '✅ 已启用' : '⚠️ 凭据无法解密，请重新配置'}`,
      `- baseUrl：\`${config.baseUrl}\``,
      `- 端点：\`${buildChatCompletionsUrl(config.baseUrl)}\``,
      `- 模型：\`${config.model || '（未设置，请执行 /llm model <模型名>）'}\``,
      `- 超时：${(config.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS) / 1000} 秒`,
      `- token 预算：${config.maxTokens ?? DEFAULT_LLM_MAX_TOKENS}（/llm maxtokens <数> 可调）`,
      `- 思考过程：${normalizeDisableThinking(config.disableThinking) ? '已关闭 ✅' : '已开启'}（/llm thinking on|off）`,
      `- LLM 请求代理：${isLLMProxyEnabled() ? '已启用' : '已关闭（直连）'}（/llm proxy on|off）`,
      `- 插件自主决策次数：${loadPluginMaxAttempts() + 1}（默认 ${DEFAULT_PLUGIN_MAX_ATTEMPTS + 1}，/llm repairs <数> 可调）`,
      `- Token 统计保留：${loadTokenRetentionDays()} 天（/llm retention <天数> 可调）`,
      `- 单循环迭代上限：${formatWorkflowLimit(workflowLimits.maxIterationsPerLoop)}（/llm workflow-loop <正整数|off>）`,
      `- 累计循环上限：${formatWorkflowLimit(workflowLimits.maxTotalIterations)}（/llm workflow-total <正整数|off>）`,
      `- 控制块嵌套深度：${formatWorkflowLimit(workflowLimits.maxNestingDepth)}（/llm workflow-depth <正整数|off>）`,
      `- apiKey：\`${config.keyHint || '****'}\`（已加密缓存）`,
      `- 更新时间：${new Date(config.updatedAt).toLocaleString()}`,
      '',
      '现已接入 LLM，需要和我自由聊天吗？[进入模型对话](./chat.html)',
    ].join('\n');
    await deps.renderMessage(text);
    return true;
  }

  // /llm repairs <1-500>：插件自主决策次数（独立于 LLM 凭据，随时可调）
  if (sub === 'repairs') {
    const raw = parts[2];
    if (!raw) {
      await deps.renderMessage(
        `ℹ️ 当前插件自主决策次数 ${loadPluginMaxAttempts() + 1}（默认 ${DEFAULT_PLUGIN_MAX_ATTEMPTS + 1}）。` +
        `\n用法：\`/llm repairs <数>\`（${MIN_PLUGIN_MAX_ATTEMPTS + 1}~${MAX_PLUGIN_MAX_ATTEMPTS + 1}）` +
        `\n说明：一次决策可以调用多个工具；100 次默认预算适合多文件开发、构建和测试。技能配方调试可按任务复杂度调整。`,
      );
      return true;
    }
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) {
      await deps.renderMessage('❌ 必须是正数，例如 `/llm repairs 5`');
      return true;
    }
    const normalized = normalizePluginMaxAttempts(n - 1);
    savePluginMaxAttempts(normalized);
    const decisions = normalized + 1;
    await deps.renderMessage(
      `✅ 插件自主决策次数已改为 ${decisions}` +
      (decisions !== n ? `（已收敛到 ${MIN_PLUGIN_MAX_ATTEMPTS + 1}~${MAX_PLUGIN_MAX_ATTEMPTS + 1}）` : '') +
      '\n下次进入对话页生效。',
    );
    return true;
  }

  // /llm retention <天数>：token 消耗统计的保留期（业务约束 1~365 天）
  if (sub === 'retention') {
    const raw = parts[2];
    if (!raw) {
      await deps.renderMessage(
        `ℹ️ 当前 Token 统计保留 ${loadTokenRetentionDays()} 天。` +
        `\n用法：\`/llm retention <天数>\`（${MIN_TOKEN_RETENTION_DAYS}~${MAX_TOKEN_RETENTION_DAYS}）`,
      );
      return true;
    }
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) {
      await deps.renderMessage('❌ 必须是正数天数，例如 `/llm retention 60`');
      return true;
    }
    const days = saveTokenRetentionDays(n);
    await deps.renderMessage(
      `✅ Token 统计保留天数已改为 ${days}` +
      (days !== n ? `（已收敛到 ${MIN_TOKEN_RETENTION_DAYS}~${MAX_TOKEN_RETENTION_DAYS}）` : '') +
      '\n下次打开 AI 对话页的「Token 消耗」时生效。',
    );
    return true;
  }

  // /llm workflow-loop|workflow-total|workflow-depth <正整数|off>：宿主资源预算（独立于 LLM 凭据）
  const workflowCmd = sub ? WORKFLOW_LIMIT_COMMANDS[sub] : undefined;
  if (workflowCmd) {
    const raw = parts[2];
    const limits = loadWorkflowLimits();
    if (!raw) {
      await deps.renderMessage(
        `ℹ️ 当前${workflowCmd.label}：${formatWorkflowLimit(limits[workflowCmd.key])}。` +
        `\n用法：\`/llm ${sub} <正整数|off>\`（off 恢复不限制；默认值为经验值，不是推导边界）`,
      );
      return true;
    }
    if (raw.toLowerCase() === 'off') {
      saveWorkflowLimit(workflowCmd.key, null);
      await deps.renderMessage(
        `✅ ${workflowCmd.label}已设为不限制（off）\n下次运行 Workflow 生效。`,
      );
      return true;
    }
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n <= 0) {
      await deps.renderMessage(
        '❌ 必须是正整数，或 `off` 表示不限制，例如 `/llm workflow-loop 200`',
      );
      return true;
    }
    saveWorkflowLimit(workflowCmd.key, n);
    await deps.renderMessage(
      `✅ ${workflowCmd.label}已改为 ${n}（经验值；可随时用 off 关闭）\n下次运行 Workflow 生效。`,
    );
    return true;
  }

  // /llm timeout <秒>
  if (sub === 'timeout') {
    const secondsRaw = parts[2];
    if (!secondsRaw) {
      await deps.renderMessage(
        `ℹ️ 当前超时 ${(loadLLMConfig()?.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS) / 1000} 秒。` +
        `\n用法：\`/llm timeout <秒>\`（${MIN_LLM_TIMEOUT_MS / 1000}~${MAX_LLM_TIMEOUT_MS / 1000} 秒）`,
      );
      return true;
    }
    const seconds = Number(secondsRaw);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      await deps.renderMessage('❌ 超时必须是正数秒数，例如 `/llm timeout 90`');
      return true;
    }
    const config = loadLLMConfig();
    if (!config) {
      await deps.renderMessage('❌ 尚未配置 LLM，请先执行 `/llm <baseUrl> <apiKey> <model>`');
      return true;
    }
    const apiKey = loadApiKey();
    if (!apiKey) {
      await deps.renderMessage('❌ 现有凭据无法解密，请重新执行 `/llm <baseUrl> <apiKey> <model>`');
      return true;
    }
    const ms = normalizeTimeoutMs(seconds * 1000);
    // 保留已有 maxtokens，避免被默认值覆盖
    saveLLMCredentials(config.baseUrl, apiKey, config.model, ms,
      config.maxTokens ?? DEFAULT_LLM_MAX_TOKENS,
      normalizeDisableThinking(config.disableThinking));
    await deps.renderMessage(`✅ 请求超时已改为 ${ms / 1000} 秒`);
    return true;
  }

  // /llm maxtokens <数>
  if (sub === 'maxtokens') {
    const raw = parts[2];
    if (!raw) {
      await deps.renderMessage(
        `ℹ️ 当前 token 预算 ${loadLLMConfig()?.maxTokens ?? DEFAULT_LLM_MAX_TOKENS}。` +
        `\n用法：\`/llm maxtokens <数>\`（${MIN_LLM_MAX_TOKENS}~${MAX_LLM_MAX_TOKENS}）`,
      );
      return true;
    }
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) {
      await deps.renderMessage('❌ 必须是正数，例如 `/llm maxtokens 8192`');
      return true;
    }
    const config = loadLLMConfig();
    if (!config) {
      await deps.renderMessage('❌ 尚未配置 LLM，请先执行 `/llm <baseUrl> <apiKey> <model>`');
      return true;
    }
    const apiKey = loadApiKey();
    if (!apiKey) {
      await deps.renderMessage('❌ 现有凭据无法解密，请重新执行 `/llm <baseUrl> <apiKey> <model>`');
      return true;
    }
    const tokens = normalizeMaxTokens(n);
    saveLLMCredentials(config.baseUrl, apiKey, config.model,
      config.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS, tokens,
      normalizeDisableThinking(config.disableThinking));
    await deps.renderMessage(
      `✅ token 预算已改为 ${tokens}` +
      (tokens !== n ? `（已收敛到 ${MIN_LLM_MAX_TOKENS}~${MAX_LLM_MAX_TOKENS}）` : ''),
    );
    return true;
  }

  // /llm thinking on|off
  if (sub === 'thinking') {
    const arg = parts[2]?.toLowerCase();
    if (arg !== 'on' && arg !== 'off') {
      const cur = normalizeDisableThinking(loadLLMConfig()?.disableThinking);
      await deps.renderMessage(
        `ℹ️ 当前思考过程：${cur ? '已关闭' : '已开启'}。\n` +
        '用法：`/llm thinking off` 关闭（默认，简单对话更快）、`/llm thinking on` 开启',
      );
      return true;
    }
    const config = loadLLMConfig();
    if (!config) {
      await deps.renderMessage('❌ 尚未配置 LLM，请先执行 `/llm <baseUrl> <apiKey> <model>`');
      return true;
    }
    const apiKey = loadApiKey();
    if (!apiKey) {
      await deps.renderMessage('❌ 现有凭据无法解密，请重新执行 `/llm <baseUrl> <apiKey> <model>`');
      return true;
    }
    // off = 关闭思考 = disableThinking true
    const disableThinking = arg === 'off';
    saveLLMCredentials(config.baseUrl, apiKey, config.model,
      config.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS,
      config.maxTokens ?? DEFAULT_LLM_MAX_TOKENS, disableThinking);
    await deps.renderMessage(
      `✅ 思考过程已${disableThinking ? '关闭' : '开启'}` +
      (disableThinking ? '（简单意图解析更快、更省 token）' : '（推理模型会先生成思考过程）'),
    );
    return true;
  }

  // /llm model <name>
  if (sub === 'model') {
    const model = parts[2];
    if (!model) {
      await deps.renderMessage('❌ 用法：`/llm model <模型名>`');
      return true;
    }
    const config = loadLLMConfig();
    if (!config) {
      await deps.renderMessage('❌ 尚未配置 LLM，请先执行 `/llm <baseUrl> <apiKey> <model>`');
      return true;
    }
    const apiKey = loadApiKey();
    if (!apiKey) {
      await deps.renderMessage('❌ 现有凭据无法解密，请重新执行 `/llm <baseUrl> <apiKey> <model>`');
      return true;
    }
    // 保留已有超时与 maxtokens，不要被 saveLLMCredentials 的默认值覆盖
    saveLLMCredentials(config.baseUrl, apiKey, model,
      config.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS,
      config.maxTokens ?? DEFAULT_LLM_MAX_TOKENS,
      normalizeDisableThinking(config.disableThinking));
    await deps.renderMessage(`✅ 模型已改为 \`${model.trim()}\``);
    return true;
  }

  // /llm （无参数）
  if (!sub) {
    await deps.renderMessage(usage());
    return true;
  }

  // /llm <baseUrl> <apiKey> [model]
  const baseUrl = parts[1]!;
  const apiKey = parts[2];
  const model = parts[3];
  if (!apiKey) {
    await deps.renderMessage(`❌ 缺少 apiKey。\n\n${usage()}`);
    return true;
  }
  if (!model) {
    await deps.renderMessage(
      '⚠️ 未指定模型名，各家端点只认自己的模型 ID（腾讯云 lkeap 用 `tc-code-latest`）。\n' +
      '请补上模型：`/llm ' + baseUrl + ' ' + maskApiKey(apiKey) + ' <model>`，或稍后 `/llm model <model>`。',
    );
    return true;
  }

  try {
    const normalized = normalizeBaseUrl(baseUrl);
    const config = saveLLMCredentials(normalized, apiKey, model);
    const text = [
      '✅ **LLM 已接入**',
      '',
      `- baseUrl：\`${config.baseUrl}\``,
      `- 端点：\`${buildChatCompletionsUrl(config.baseUrl)}\``,
      `- 模型：\`${config.model}\``,
      `- 超时：${(config.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS) / 1000} 秒`,
      `- token 预算：${config.maxTokens ?? DEFAULT_LLM_MAX_TOKENS}`,
      `- 思考过程：${config.disableThinking ? '已关闭 ✅' : '已开启'}`,
      `- apiKey：\`${config.keyHint}\`（已加密缓存到 localStorage）`,
      '',
      '后续自然语言将由 LLM 解析；命令（`/` 开头）仍本地处理。',
      '现已接入 LLM，需要和我自由聊天吗？[进入模型对话](./chat.html)',
    ].join('\n');
    await deps.renderMessage(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await deps.renderMessage(`❌ 配置失败：${message}`);
  }
  return true;
}
