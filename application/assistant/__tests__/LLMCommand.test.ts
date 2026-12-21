import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { buildLLMStatusText, isLLMCommand, redactCommand, handleLLMCommand } from '../LLMCommand';
import { isLLMProxyEnabled } from '../../../infrastructure/llm/LLMProxyUrl';
import { saveLLMCredentials } from '../../../infrastructure/llm/LLMCredentialStore';
import { loadPluginMaxAttempts, resetPluginMaxAttemptsForTest } from '../../plugin/PluginConfig';
import {
  loadTokenRetentionDays, resetTokenRetentionDaysForTest,
} from '../../token/TokenUsageConfig';
import {
  loadWorkflowLimits, resetWorkflowLimitsForTest,
} from '../../skill/WorkflowConfig';
import {
  DEFAULT_TASK_UPGRADE_THRESHOLD, loadTaskUpgradeThreshold, resetTaskUpgradeThresholdForTest,
} from '../../chat/TaskUpgradeConfig';

const workflowCommands = ['workflow-loop', 'workflow-total', 'workflow-depth'] as const;

describe('buildLLMStatusText', () => {
  it('聊天入口使用站点根路径，兼容 Web 与 Windows 本地服务器', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, String(value)); },
      removeItem: (key: string) => { values.delete(key); },
      clear: () => values.clear(),
      key: (index: number) => [...values.keys()][index] ?? null,
      get length() { return values.size; },
    });

    try {
      saveLLMCredentials('https://api.example.com/v1', 'sk-test-key-1234567890', 'test-model');
      const status = buildLLMStatusText();
      expect(status).toContain('[进入模型对话](/assistant/chat.html)');
      expect(status).not.toContain('[进入模型对话](./chat.html)');
      expect(status).toContain('## 🤖 LLM 运行状态');
      expect(status).toContain('### 接入信息');
      expect(status).toContain('### 请求参数');
      expect(status).toContain('### Agent 执行限制');
      expect(status).toContain('### 统计与安全');
      expect(status).toContain('- **请求超时**：');
      expect(status).toContain('- **最大输出 Token**：');
      expect(status).toContain('- **请求代理**：');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('isLLMCommand', () => {
  it('匹配主命令，大小写不敏感', () => {
    expect(isLLMCommand('/llm https://x sk-abc')).toBe(true);
    expect(isLLMCommand('/LLM status')).toBe(true);
    expect(isLLMCommand('  /llm off  ')).toBe(true);
  });

  it('不匹配其它命令或自然语言', () => {
    expect(isLLMCommand('/help')).toBe(false);
    expect(isLLMCommand('/llm2 foo')).toBe(false);
    expect(isLLMCommand('帮我查柯洁')).toBe(false);
  });
});

describe('redactCommand', () => {
  it('旧式命令行凭据整体脱敏，避免 API Key 进入聊天历史', () => {
    const raw = '/llm https://API.Example.COM/V1 sk-AbCdEfGhIjKlMnOp MODEL-X';
    const out = redactCommand(raw);
    expect(out).toBe('/llm [参数已隐藏，请使用 /llm configure]');
    expect(out).not.toContain('sk-AbCdEfGhIjKlMnOp');
    expect(out).not.toContain('API.Example.COM');
  });

  it('配置入口和普通设置命令不受影响', () => {
    expect(redactCommand('/llm configure')).toBe('/llm configure');
    expect(redactCommand('/llm status')).toBe('/llm status');
    expect(redactCommand('/llm off')).toBe('/llm off');
    expect(redactCommand('/llm timeout 90')).toBe('/llm timeout 90');
    expect(redactCommand('/llm maxtokens 8192')).toBe('/llm maxtokens 8192');
    expect(redactCommand('/llm model qwen-plus')).toBe('/llm [参数已隐藏，请使用 /llm configure]');
  });

  it('普通文本不受影响', () => {
    expect(redactCommand('帮我下载柯洁的棋谱')).toBe('帮我下载柯洁的棋谱');
  });
});

describe('/llm 帮助信息与配置入口', () => {
  it('帮助引导使用 configure 弹层，不再展示命令行凭据配置', async () => {
    let shown = '';
    await handleLLMCommand('/llm', { renderMessage: async (c) => { shown = c; } });
    expect(shown).toContain('/llm configure');
    expect(shown).not.toContain('<baseUrl>');
    expect(shown).not.toContain('/llm model');
    expect(shown).toContain('/llm timeout');
    expect(shown).toContain('/llm repairs');
    expect(shown).toContain('/llm task-upgrade');
    expect(shown).toContain('/llm proxy on|off|status');
    expect(shown).toContain('/llm trace');
    expect(shown).toContain('/llm trace clear');
    expect(shown).toContain('/llm workflow-depth');
    expect(shown).toContain('/llm retention');
    expect(shown).not.toContain('| 命令 |');
    // Task 升级不是 /llm 子命令，而是执行过程卡片上的用户主动操作。
    expect(shown).toContain('升级为任务');
    expect(shown).toContain('保留当前对话和已完成结果');
    expect(shown).toContain('生成并保存任务计划');
    expect(shown).toContain('/llm task-upgrade');
  });

  it('configure 打开弹层，不把凭据作为命令参数', async () => {
    const openConfigureDialog = vi.fn();
    let shown = '';
    await handleLLMCommand('/llm configure', {
      renderMessage: async (c) => { shown = c; },
      openConfigureDialog,
    });
    expect(openConfigureDialog).toHaveBeenCalledOnce();
    expect(shown).toBe('');
  });

  it('拒绝旧式命令行配置', async () => {
    let shown = '';
    await handleLLMCommand('/llm https://api.example.com/v1 sk-secret model-id', {
      renderMessage: async (c) => { shown = c; },
    });
    expect(shown).toContain('/llm configure');
    expect(shown).not.toContain('sk-secret');
  });
});

describe('/llm repairs（模型自主决策次数可配置）', () => {
  it('无参数显示当前值，默认 100 次决策', async () => {
    resetPluginMaxAttemptsForTest();
    let shown = '';
    await handleLLMCommand('/llm repairs', { renderMessage: async (c) => { shown = c; } });
    expect(shown).toContain('当前模型自主决策次数 100');
    expect(shown).toContain('/llm repairs');
    resetPluginMaxAttemptsForTest();
  });

  it('合法值保存并提示', async () => {
    resetPluginMaxAttemptsForTest();
    let shown = '';
    await handleLLMCommand('/llm repairs 5', { renderMessage: async (c) => { shown = c; } });
    expect(shown).toContain('已改为 5');
    expect(loadPluginMaxAttempts()).toBe(4);
    resetPluginMaxAttemptsForTest();
  });

  it('越界收敛到 1~500', async () => {
    resetPluginMaxAttemptsForTest();
    await handleLLMCommand('/llm repairs 999', { renderMessage: async () => {} });
    expect(loadPluginMaxAttempts()).toBe(499);
    await handleLLMCommand('/llm repairs 1', { renderMessage: async () => {} });
    expect(loadPluginMaxAttempts()).toBe(0);
    // 0 / 负数由命令层直接拒绝，不覆盖已有值
    await handleLLMCommand('/llm repairs 0', { renderMessage: async () => {} });
    expect(loadPluginMaxAttempts()).toBe(0);
    await handleLLMCommand('/llm repairs 3', { renderMessage: async () => {} });
    await handleLLMCommand('/llm repairs 500', { renderMessage: async () => {} });
    expect(loadPluginMaxAttempts()).toBe(499);
    resetPluginMaxAttemptsForTest();
  });

  it('非正数 / 非数字给出错误提示', async () => {
    let shown = '';
    await handleLLMCommand('/llm repairs abc', { renderMessage: async (c) => { shown = c; } });
    expect(shown).toContain('❌');
  });
});

describe('/llm workflow-*（Workflow 资源预算，默认有限经验值）', () => {
  const cases = [
    { sub: 'workflow-loop', key: 'maxIterationsPerLoop' as const },
    { sub: 'workflow-total', key: 'maxTotalIterations' as const },
    { sub: 'workflow-depth', key: 'maxNestingDepth' as const },
  ];

  it('三个预算默认都是有限正整数，不是“不限制”', () => {
    resetWorkflowLimitsForTest();
    const limits = loadWorkflowLimits();
    for (const { key } of cases) {
      expect(Number.isSafeInteger(limits[key])).toBe(true);
      expect(limits[key]!).toBeGreaterThan(0);
    }
    resetWorkflowLimitsForTest();
  });

  it.each(cases)('$sub 支持正整数 / off，且无参查询显示经验值', async ({ sub, key }) => {
    resetWorkflowLimitsForTest();
    let shown = '';
    await handleLLMCommand(`/llm ${sub}`, { renderMessage: async (c) => { shown = c; } });
    expect(shown).toContain('经验值');
    expect(shown).toContain('/llm ' + sub);

    await handleLLMCommand(`/llm ${sub} 250`, { renderMessage: async (c) => { shown = c; } });
    expect(shown).toContain('已改为 250');
    expect(loadWorkflowLimits()[key]).toBe(250);

    await handleLLMCommand(`/llm ${sub} off`, { renderMessage: async (c) => { shown = c; } });
    expect(shown).toContain('不限制');
    expect(loadWorkflowLimits()[key]).toBe(null);
    resetWorkflowLimitsForTest();
  });

  it.each(cases)('$sub 拒绝 0 / 负数 / 小数 / 非数字，不覆盖已有值', async ({ sub, key }) => {
    resetWorkflowLimitsForTest();
    await handleLLMCommand(`/llm ${sub} 37`, { renderMessage: async () => {} });
    expect(loadWorkflowLimits()[key]).toBe(37);
    for (const bad of ['0', '-1', '1.5', 'abc']) {
      let shown = '';
      await handleLLMCommand(`/llm ${sub} ${bad}`, { renderMessage: async (c) => { shown = c; } });
      expect(shown).toContain('❌');
      expect(loadWorkflowLimits()[key]).toBe(37);
    }
    resetWorkflowLimitsForTest();
  });

  it('非法持久化值回退到默认经验值，而不是变成“不限制”', async () => {
    resetWorkflowLimitsForTest();
    // node 测试环境无 localStorage：仅覆盖命令层契约；parseLimit 的坏 storage 回退
    // 在 WorkflowConfig.test.ts 里通过注入 Storage 桩验证。
    let shown = '';
    await handleLLMCommand('/llm status', { renderMessage: async (c) => { shown = c; } });
    // 未配置 LLM 凭据时 status 走早退分支，不展示预算，不应误判为 off
    expect(shown).not.toContain('不限制');
    resetWorkflowLimitsForTest();
  });

  it('buildLLMStatusText 未配置时返回 null，与 /llm status 的早退提示一致', async () => {
    // 配置弹层保存后直接调用 status 接口刷新，不再 send '/llm status'；
    // 未配置场景下两条路径必须给出同一提示，避免出现空白状态块。
    expect(buildLLMStatusText()).toBeNull();
    let shown = '';
    await handleLLMCommand('/llm status', { renderMessage: async (c) => { shown = c; } });
    expect(shown).toBe('ℹ️ 尚未配置 LLM。使用 `/llm configure` 接入。');
  });
});

describe('/llm task-upgrade（自动升级阈值）', () => {
  it('默认阈值为 50 次实质决策，无参数可查询', async () => {
    resetTaskUpgradeThresholdForTest();
    let shown = '';
    await handleLLMCommand('/llm task-upgrade', { renderMessage: async (c) => { shown = c; } });
    expect(loadTaskUpgradeThreshold()).toBe(DEFAULT_TASK_UPGRADE_THRESHOLD);
    expect(shown).toContain('50');
    expect(shown).toContain('实质决策');
    resetTaskUpgradeThresholdForTest();
  });

  it('可设置阈值并通过 off 关闭', async () => {
    resetTaskUpgradeThresholdForTest();
    let shown = '';
    await handleLLMCommand('/llm task-upgrade 80', { renderMessage: async (c) => { shown = c; } });
    expect(loadTaskUpgradeThreshold()).toBe(80);
    expect(shown).toContain('80');
    await handleLLMCommand('/llm task-upgrade off', { renderMessage: async (c) => { shown = c; } });
    expect(loadTaskUpgradeThreshold()).toBe(null);
    expect(shown).toContain('关闭');
    resetTaskUpgradeThresholdForTest();
  });

  it('拒绝越界、非整数和多余参数', async () => {
    resetTaskUpgradeThresholdForTest();
    let shown = '';
    for (const command of ['/llm task-upgrade 0', '/llm task-upgrade 501', '/llm task-upgrade 1.5', '/llm task-upgrade abc', '/llm task-upgrade 20 extra']) {
      await handleLLMCommand(command, { renderMessage: async (c) => { shown = c; } });
      expect(shown).toContain('❌');
    }
    expect(loadTaskUpgradeThreshold()).toBe(DEFAULT_TASK_UPGRADE_THRESHOLD);
    resetTaskUpgradeThresholdForTest();
  });
});

describe('/llm retention（Token 统计保留天数）', () => {
  it('无参数显示当前值，缺省 30 天', async () => {
    resetTokenRetentionDaysForTest();
    let shown = '';
    await handleLLMCommand('/llm retention', { renderMessage: async (c) => { shown = c; } });
    expect(shown).toContain('当前 Token 统计保留 30 天');
    expect(shown).toContain('/llm retention');
  });

  it('合法值保存并提示', async () => {
    resetTokenRetentionDaysForTest();
    let shown = '';
    await handleLLMCommand('/llm retention 60', { renderMessage: async (c) => { shown = c; } });
    expect(shown).toContain('已改为 60');
    expect(loadTokenRetentionDays()).toBe(60);
    resetTokenRetentionDaysForTest();
  });

  it('越界收敛到 1~365', async () => {
    resetTokenRetentionDaysForTest();
    await handleLLMCommand('/llm retention 999', { renderMessage: async () => {} });
    expect(loadTokenRetentionDays()).toBe(365);
    await handleLLMCommand('/llm retention 1', { renderMessage: async () => {} });
    expect(loadTokenRetentionDays()).toBe(1);
    // 0 / 负数由命令层直接拒绝，不覆盖已有值
    await handleLLMCommand('/llm retention 0', { renderMessage: async () => {} });
    expect(loadTokenRetentionDays()).toBe(1);
    resetTokenRetentionDaysForTest();
  });

  it('非正数 / 非数字给出错误提示', async () => {
    let shown = '';
    await handleLLMCommand('/llm retention abc', { renderMessage: async (c) => { shown = c; } });
    expect(shown).toContain('❌');
  });

  it('redactCommand 不把 retention 参数当 apiKey 打码', () => {
    expect(redactCommand('/llm retention 90')).toBe('/llm retention 90');
  });
});


describe('/llm proxy（LLM 请求代理 bypass）', () => {
  const storage = new Map<string, string>();
  beforeEach(() => {
    storage.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, String(value)); },
      removeItem: (key: string) => { storage.delete(key); },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('默认启用代理，off 持久化关闭，on 恢复', async () => {
    expect(isLLMProxyEnabled()).toBe(true);
    let shown = '';
    await handleLLMCommand('/llm proxy off', { renderMessage: async (content) => { shown = content; } });
    expect(isLLMProxyEnabled()).toBe(false);
    expect(storage.get('weiqi.llm.proxy.enabled')).toBe('false');
    expect(shown).toContain('已关闭');

    await handleLLMCommand('/llm proxy on', { renderMessage: async (content) => { shown = content; } });
    expect(isLLMProxyEnabled()).toBe(true);
    expect(storage.get('weiqi.llm.proxy.enabled')).toBe('true');
    expect(shown).toContain('**LLM 请求代理已开启**');
    expect(shown).toContain('- 后续 LLM 请求将经过当前环境代理。');
    expect(shown).not.toContain('\\\\|');
  });

  it('status 显示当前代理状态，且不要求先配置 LLM', async () => {
    let shown = '';
    await handleLLMCommand('/llm proxy status', { renderMessage: async (content) => { shown = content; } });
    expect(shown).toContain('已启用');
    await handleLLMCommand('/llm proxy off', { renderMessage: async () => {} });
    await handleLLMCommand('/llm proxy status', { renderMessage: async (content) => { shown = content; } });
    expect(shown).toContain('已关闭');
  });

  it('无效参数不改变当前设置', async () => {
    let shown = '';
    await handleLLMCommand('/llm proxy maybe', { renderMessage: async (content) => { shown = content; } });
    expect(shown).toContain('用法');
    expect(isLLMProxyEnabled()).toBe(true);
  });
});

describe('/llm trace 文件导出', () => {
  it('只触发 JSON 文件下载，不把日志正文写入聊天消息', async () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
      clear: () => values.clear(),
      key: (index: number) => [...values.keys()][index] ?? null,
      get length() { return values.size; },
    });
    const store = await import('../../chat/ToolLoopTraceStore');
    store.clearLatestLLMTrace();
    const id = store.beginLLMTrace({ source: 'plugin' });
    store.appendLLMTrace(id, { type: 'model_response', text: 'private trace content' });
    store.finishLLMTrace(id, { modelCalls: 1, decisions: 1 });
    let shown = '';
    let downloaded: { filename: string; content: string; mimeType: string } | undefined;
    await handleLLMCommand('/llm trace', {
      renderMessage: async (content) => { shown = content; },
      downloadFile: (filename, content, mimeType) => { downloaded = { filename, content, mimeType }; },
    });
    expect(downloaded?.filename).toMatch(/^weiqi-agent-trace-.*\.json$/);
    expect(downloaded?.mimeType).toContain('application/json');
    expect(downloaded?.content).toContain('private trace content');
    expect(shown).toContain('已导出');
    expect(shown).not.toContain('private trace content');
    store.clearLatestLLMTrace();
    vi.unstubAllGlobals();
  });
});
