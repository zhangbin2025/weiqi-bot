/**
 * /llm 命令处理
 * @module application/assistant/LLMCommand
 *
 * ⚠️ 安全要点
 * 1. 必须在通用 sendMessage 流程「之前」拦截：旧式参数可能包含 API Key，
 *    必须先脱敏，避免明文进入 IndexedDB 或 exportHistory。
 * 2. 只对命令关键字做大小写不敏感比较；Base URL、API Key、Model 由配置弹层处理。
 *
 * 用法与完整参数说明由 usage() 统一维护，包含 configure、status、off、timeout、
 * maxtokens、thinking、proxy、repairs、task-upgrade、workflow-*、retention 和 trace 子命令。
 */

import {
  saveLLMCredentials,
  loadLLMConfig,
  loadApiKey,
  clearLLMCredentials,
  buildChatCompletionsUrl,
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
import { loadTaskUpgradeThreshold, saveTaskUpgradeThreshold, DEFAULT_TASK_UPGRADE_THRESHOLD, MIN_TASK_UPGRADE_THRESHOLD, MAX_TASK_UPGRADE_THRESHOLD } from '../chat/TaskUpgradeConfig';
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
  /** 打开图形化 LLM 配置弹层。 */
  openConfigureDialog?: (() => void) | undefined;
  /** 触发浏览器文件下载，不把日志正文塞进聊天历史。 */
  downloadFile?: (filename: string, content: string, mimeType: string) => void;
}

/** 是否是 /llm 命令（主命令匹配，大小写不敏感） */
export function isLLMCommand(raw: string): boolean {
  return raw.trim().split(/\s+/)[0]?.toLowerCase() === '/llm';
}

function usage(): string {
  return [
    '🤖 **LLM 命令帮助**',
    '',
    '**接入与状态**',
    '- `/llm configure`：打开配置弹层，设置 Base URL、API Key 和 Model。',
    '- `/llm status`：查看当前 LLM 配置、代理状态和执行限制。',
    '- `/llm off`：关闭 LLM 并清除本地凭据。',
    '',
    '**请求参数**',
    '- `/llm timeout <秒>`：设置请求超时（5～300 秒，默认 300 秒）。不带参数可查看当前值。',
    '- `/llm maxtokens <数>`：设置最大输出 Token（512～16384，默认 4096）。不带参数可查看当前值。',
    '- `/llm thinking on|off`：开启或关闭推理模型的思考过程；默认关闭。',
    '- `/llm proxy on|off|status`：开启代理、关闭代理（直连 LLM 端点）或查看状态；默认开启。',
    '',
    '**Agent 与 Workflow 限制**',
    '- `/llm repairs <1-500>`：设置模型自主决策次数（默认 100）。',
    '- `/llm task-upgrade <1-500|off>`：设置自动升级为任务的阈值（默认关闭）；不带参数查看，`off` 关闭。',
    '- 执行过程中可点击过程卡片上的「升级为任务」按钮：保留当前对话和已完成结果，由模型生成并保存任务计划。',
    '- `/llm workflow-loop <正整数|off>`：设置单循环迭代上限；不带参数查看，使用 `off` 取消限制。',
    '- `/llm workflow-total <正整数|off>`：设置累计循环上限；不带参数查看，使用 `off` 取消限制。',
    '- `/llm workflow-depth <正整数|off>`：设置控制块嵌套深度；不带参数查看，使用 `off` 取消限制。',
    '',
    '**统计与诊断**',
    '- `/llm retention <1-365>`：设置 Token 统计保留天数（默认 30 天）。不带参数可查看当前值。',
    '- `/llm trace`：导出最近一次 Agent 执行日志为 JSON 文件。',
    '- `/llm trace clear`：清除本地 Agent 执行日志。',
    '',
    '**说明**',
    '- Base URL 使用 OpenAI 兼容端点，例如 `https://api.example.com/v1`；模型名填写服务商提供的模型 ID。',
    '- 凭据只在配置弹层中填写，不支持通过命令行传入 API Key。',
  ].join('\n');
}

/** 子命令关键字；model 仅供旧输入格式的脱敏器识别，命令处理层不再支持它。 */
export const LLM_SUBCOMMANDS = new Set([
  'configure', 'model', 'status', 'off', 'timeout', 'maxtokens', 'thinking', 'repairs', 'task-upgrade', 'retention', 'trace',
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

/**
 * 组装 /llm status 的展示文本（脱敏）。
 * 返回 null 表示尚未配置 LLM；供命令处理与配置弹层保存后的直接刷新共用。
 */
export function buildLLMStatusText(): string | null {
  const config = loadLLMConfig();
  if (!config) return null;
  const usable = loadApiKey() !== null;
  const workflowLimits = loadWorkflowLimits();
  const statusLabel = usable ? '🟢 已启用' : '🟠 凭据无法解密，请重新配置';
  const model = config.model || '未设置（请重新配置模型）';
  return [
    '## 🤖 LLM 运行状态',
    '',
    `> ${statusLabel}`,
    '',
    '### 接入信息',
    `- **服务地址**：\`${config.baseUrl}\``,
    `- **请求端点**：\`${buildChatCompletionsUrl(config.baseUrl)}\``,
    `- **模型**：\`${model}\``,
    '',
    '### 请求参数',
    `- **请求超时**：${(config.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS) / 1000} 秒（\`/llm timeout <秒>\`）`,
    `- **最大输出 Token**：${config.maxTokens ?? DEFAULT_LLM_MAX_TOKENS}（\`/llm maxtokens <数>\`）`,
    `- **思考过程**：${normalizeDisableThinking(config.disableThinking) ? '关闭' : '开启'}（\`/llm thinking on|off\`）`,
    `- **请求代理**：${isLLMProxyEnabled() ? '🟢 启用' : '⚪ 直连'}（\`/llm proxy on|off|status\`）`,
    '',
    '### Agent 执行限制',
    `- **自主决策次数**：${loadPluginMaxAttempts() + 1}（默认 ${DEFAULT_PLUGIN_MAX_ATTEMPTS + 1}，\`/llm repairs <数>\`）`,
    `- **自动升级为任务**：${loadTaskUpgradeThreshold() === null ? '关闭（off）' : `达到 ${loadTaskUpgradeThreshold()} 次实质决策`}（默认 ${DEFAULT_TASK_UPGRADE_THRESHOLD === null ? 'off' : DEFAULT_TASK_UPGRADE_THRESHOLD}，\`/llm task-upgrade <数|off>\`）`,
    `- **单循环迭代上限**：${formatWorkflowLimit(workflowLimits.maxIterationsPerLoop)}（\`/llm workflow-loop <正整数|off>\`）`,
    `- **累计循环上限**：${formatWorkflowLimit(workflowLimits.maxTotalIterations)}（\`/llm workflow-total <正整数|off>\`）`,
    `- **控制块嵌套深度**：${formatWorkflowLimit(workflowLimits.maxNestingDepth)}（\`/llm workflow-depth <正整数|off>\`）`,
    '',
    '### 统计与安全',
    `- **Token 统计保留**：${loadTokenRetentionDays()} 天（\`/llm retention <天数>\`）`,
    `- **API Key**：\`${config.keyHint || '****'}\`（本地加密缓存，仅显示脱敏信息）`,
    `- **配置更新时间**：${new Date(config.updatedAt).toLocaleString()}`,
    '',
    '---',
    '[进入模型对话](/assistant/chat.html)',
  ].join('\n');
}

/** 把用户输入的命令渲染成脱敏版本（主命令 + 参数名，不含 apiKey 明文） */
export function redactCommand(raw: string): string {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  if (parts[0]?.toLowerCase() !== '/llm') return raw.trim();
  const sub = (parts[1] ?? '').toLowerCase();
  // 未知参数形式可能是旧式明文凭据命令，整体隐藏后再写入聊天历史。
  if (!sub) return raw.trim();
  if (sub === 'configure') {
    return parts.length === 2 ? raw.trim() : '/llm [参数已隐藏，请使用 /llm configure]';
  }
  if (sub !== 'model' && LLM_SUBCOMMANDS.has(sub)) return raw.trim();
  return '/llm [参数已隐藏，请使用 /llm configure]';
}

/** 处理 /llm。返回 true 表示已消费该命令。 */
export async function handleLLMCommand(raw: string, deps: LLMCommandDeps): Promise<boolean> {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  const main = parts[0]?.toLowerCase();
  if (main !== '/llm') return false;

  const sub = parts[1]?.toLowerCase();

  // /llm configure：凭据只在弹层中输入，绝不经过命令文本。
  if (sub === 'configure') {
    if (parts.length !== 2) {
      await deps.renderMessage('用法：/llm configure');
      return true;
    }
    if (!deps.openConfigureDialog) {
      await deps.renderMessage('当前页面暂不支持打开 LLM 配置弹层。');
      return true;
    }
    deps.openConfigureDialog();
    return true;
  }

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
        `**LLM 请求代理**：${isLLMProxyEnabled() ? '🟢 已启用（走当前环境代理）' : '⚪ 已关闭（直连配置的 LLM 端点）'}。\n\n` +
        '- 关闭代理：`/llm proxy off`\n' +
        '- 恢复代理：`/llm proxy on`',
      );
      return true;
    }
    try {
      const enabled = action === 'on';
      setLLMProxyEnabled(enabled);
      await deps.renderMessage(
        `✅ **LLM 请求代理已${enabled ? '开启' : '关闭'}**。\n\n${enabled
          ? '- 后续 LLM 请求将经过当前环境代理。'
          : '- 后续 LLM 请求将直连配置的端点。\n- web_fetch 和其它业务代理不受影响。'}`,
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
    const text = buildLLMStatusText();
    await deps.renderMessage(text ?? 'ℹ️ 尚未配置 LLM。使用 `/llm configure` 接入。');
    return true;
  }

  // /llm repairs <1-500>：模型自主决策次数（独立于 LLM 凭据，随时可调）
  if (sub === 'repairs') {
    const raw = parts[2];
    if (!raw) {
      await deps.renderMessage(
        `ℹ️ 当前模型自主决策次数 ${loadPluginMaxAttempts() + 1}（默认 ${DEFAULT_PLUGIN_MAX_ATTEMPTS + 1}）。` +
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
      `✅ 模型自主决策次数已改为 ${decisions}` +
      (decisions !== n ? `（已收敛到 ${MIN_PLUGIN_MAX_ATTEMPTS + 1}~${MAX_PLUGIN_MAX_ATTEMPTS + 1}）` : '') +
      '\n下次进入对话页生效。',
    );
    return true;
  }

  // /llm task-upgrade <次数|off>：达到实质决策阈值后自动升级为持久化任务
  if (sub === 'task-upgrade') {
    const raw = parts[2]?.toLowerCase();
    if (parts.length > 3) {
      await deps.renderMessage('❌ 用法：`/llm task-upgrade <1-500|off>`');
      return true;
    }
    const current = loadTaskUpgradeThreshold();
    if (!raw) {
      await deps.renderMessage(
        `ℹ️ 当前自动升级阈值：${current === null ? '关闭（off）' : `达到 ${current} 次实质决策时自动升级`}。\n用法：\`/llm task-upgrade <1-500|off>\`（默认 off；设置正整数开启自动升级）`,
      );
      return true;
    }
    if (raw === 'off') {
      saveTaskUpgradeThreshold(null);
      await deps.renderMessage('✅ 已关闭自动升级为任务。');
      return true;
    }
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < MIN_TASK_UPGRADE_THRESHOLD || n > MAX_TASK_UPGRADE_THRESHOLD) {
      await deps.renderMessage(`❌ 阈值必须是 ${MIN_TASK_UPGRADE_THRESHOLD}~${MAX_TASK_UPGRADE_THRESHOLD} 的正整数，或 \`off\`。例如：\`/llm task-upgrade 50\``);
      return true;
    }
    saveTaskUpgradeThreshold(n);
    await deps.renderMessage(`✅ 自动升级阈值已设为 ${n} 次实质决策；达到阈值后将在当前任务执行过程中自动升级。`);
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
      await deps.renderMessage('❌ 尚未配置 LLM，请先执行 `/llm configure`');
      return true;
    }
    const apiKey = loadApiKey();
    if (!apiKey) {
      await deps.renderMessage('❌ 现有凭据无法解密，请重新执行 `/llm configure`');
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
      await deps.renderMessage('❌ 尚未配置 LLM，请先执行 `/llm configure`');
      return true;
    }
    const apiKey = loadApiKey();
    if (!apiKey) {
      await deps.renderMessage('❌ 现有凭据无法解密，请重新执行 `/llm configure`');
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
      await deps.renderMessage('❌ 尚未配置 LLM，请先执行 `/llm configure`');
      return true;
    }
    const apiKey = loadApiKey();
    if (!apiKey) {
      await deps.renderMessage('❌ 现有凭据无法解密，请重新执行 `/llm configure`');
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

  // /llm （无参数）
  if (!sub) {
    await deps.renderMessage(usage());
    return true;
  }

  // 凭据配置不再接受命令行参数，避免密钥进入聊天记录。
  await deps.renderMessage('不再支持通过命令行配置 LLM。请使用 /llm configure 打开配置弹层。');
  return true;
}
