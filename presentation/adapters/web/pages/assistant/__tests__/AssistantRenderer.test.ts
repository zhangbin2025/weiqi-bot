/**
 * AssistantRenderer：LLM 聊天回复用普通消息块 + 「聊天」意图标识
 * 分类/识别/跳转规则不受影响，这里只锁「显示」行为。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AssistantRenderer } from '../AssistantRenderer';

vi.mock('marked', () => ({
  marked: {
    setOptions: vi.fn(),
    parse: vi.fn(async (t: string) => `<p>${t}</p>`),
  },
}));

describe('AssistantRenderer 聊天意图标识', () => {
  let renderer: AssistantRenderer;

  beforeEach(() => {
    document.body.innerHTML = '<div id="chatContainer"></div>';
    Element.prototype.scrollIntoView = vi.fn();
    renderer = new AssistantRenderer();
  });

  afterEach(() => { vi.restoreAllMocks(); });

  const firstMessage = () => document.querySelector('#chatContainer .message') as HTMLElement;

  it('variant=chat：普通消息块 + 「聊天」徽章，无 chat class', async () => {
    await renderer.renderMessage('是呀，天气好适合摆一盘棋', false, null, null,
      undefined, undefined, false, undefined, undefined, 'chat');
    const msg = firstMessage();
    expect(msg.className).toBe('message assistant');           // 样式完全普通
    const badges = msg.querySelectorAll('.intent-badge');
    expect(badges.length).toBe(1);
    expect(badges[0].textContent).toBe('聊天');
  });

  it('不传 variant 的普通助手消息没有徽章', async () => {
    await renderer.renderMessage('一条普通回复', false, null, null,
      undefined, undefined, false);
    expect(firstMessage().querySelectorAll('.intent-badge').length).toBe(0);
  });

  it('消息正文渲染完成后再次滚动到底部', async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    await renderer.renderMessage('远程服务当前不可用', false, null, null,
      undefined, undefined, false);
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'smooth', block: 'end' });
  });

  it('功能意图徽章照旧用 INTENT_CONFIG 中文名', async () => {
    await renderer.renderMessage('已为你跳转', false, 'query_player', { player: '柯洁' });
    expect(firstMessage().querySelector('.intent-badge')?.textContent).toBe('查询棋手');
  });

  it('旧历史数据 intent=chat 也显示「聊天」而非英文，且不重复', async () => {
    await renderer.renderMessage('旧闲聊', false, 'chat', null,
      undefined, undefined, false, undefined, undefined, 'chat');
    const badges = firstMessage().querySelectorAll('.intent-badge');
    expect(badges.length).toBe(1);
    expect(badges[0].textContent).toBe('聊天');
  });

  it('用户消息即使带 variant 也不显示徽章', async () => {
    await renderer.renderMessage('你好', true, null, null,
      undefined, undefined, false, undefined, undefined, 'chat');
    expect(firstMessage().className).toContain('user');
    expect(firstMessage().querySelectorAll('.intent-badge').length).toBe(0);
  });

  it('流式消息逐段追加，完成后在同一消息块内转成 Markdown', async () => {
    expect(renderer.beginStreamingMessage()).toBe(true);
    renderer.appendStreamingMessage('第一段');
    renderer.appendStreamingMessage('第二段');
    const message = firstMessage();
    expect(message.querySelector('.markdown-content')?.textContent).toBe('第一段第二段');
    await renderer.finishStreamingMessage('第一段第二段');
    expect(document.querySelectorAll('#chatContainer .message')).toHaveLength(1);
    expect(message.querySelector('.markdown-content')?.innerHTML).toBe('<p>第一段第二段</p>');
    expect(message.querySelector('.message-actions')).not.toBeNull();
  });

  it('工具调用轮次撤销临时流式消息', () => {
    renderer.beginStreamingMessage();
    renderer.appendStreamingMessage('这不是最终回答');
    renderer.resetStreamingMessage();
    expect(document.querySelectorAll('#chatContainer .message')).toHaveLength(0);
  });

  it('旁路展示块在复制前显示引用图标，并可持久化切换状态', async () => {
    const onToggleContextLink = vi.fn(async () => true);
    renderer.setMessageActions({ onDelete: vi.fn(async () => true), onToggleContextLink });
    await renderer.renderMessage('执行完成', false, null, null,
      undefined, undefined, false, undefined, 456, undefined,
      '工作流输出', undefined, true, 'msg:workflow', false);
    const message = firstMessage();
    const actions = Array.from(message.querySelectorAll<HTMLButtonElement>('.message-actions button'));
    expect(actions.map((button) => button.classList.contains('message-action-context-link')))
      .toEqual([true, false, false]);
    const quote = actions[0]!;
    expect(quote.title).toBe('引用');
    quote.click();
    await vi.waitFor(() => expect(onToggleContextLink).toHaveBeenCalledWith('msg:workflow', true));
    await vi.waitFor(() => expect(quote.title).toBe('已引用'));
    quote.click();
    await vi.waitFor(() => expect(onToggleContextLink).toHaveBeenLastCalledWith('msg:workflow', false));
    await vi.waitFor(() => expect(quote.title).toBe('引用'));
  });

  it('新消息的复制/删除按钮挂载在时间栏内', async () => {
    await renderer.renderMessage('消息正文', false, null, null, undefined, undefined, false);
    const timeRow = firstMessage().querySelector('.message-time');
    expect(timeRow?.querySelector('.message-actions')).not.toBeNull();
    expect(timeRow?.querySelectorAll('.message-action-btn')).toHaveLength(2);
  });

  it('复制成功后图标切换为勾号，并在短暂反馈后恢复', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      await renderer.renderMessage('复制反馈测试', false, null, null, undefined, undefined, false);
      const button = firstMessage().querySelector<HTMLButtonElement>('.message-actions .message-action-btn')!;
      button.click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
      await vi.waitFor(() => expect(button.classList.contains('is-copied')).toBe(true));
      expect(button.querySelector('path')?.getAttribute('d')).toContain('M5 12.5');
      vi.advanceTimersByTime(1200);
      expect(button.classList.contains('is-copied')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('临时消息可以隐藏删除按钮', async () => {
    await renderer.renderMessage('附件下载失败：用户取消', false, null, null,
      undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, false);
    expect(firstMessage().querySelector('.message-action-delete')).toBeNull();
    expect(firstMessage().querySelector('.message-actions .message-action-btn')).not.toBeNull();
  });

  it('首次渲染的生成附件使用已注册的下载处理器', async () => {
    const blob = new Blob(['hello'], { type: 'text/plain' });
    const download = vi.fn();
    renderer.setAttachmentDownloadHandler(download);
    await renderer.renderMessage('已生成文件', false, null, null, undefined, undefined, false,
      undefined, undefined, undefined, undefined, [{ kind: 'file', label: 'hello.txt', mimeType: 'text/plain', blob }]);
    const link = firstMessage().querySelector<HTMLAnchorElement>('.msg-attachment-download[download]')!;
    link.click();
    expect(download).toHaveBeenCalledWith(blob, 'hello.txt');
  });

  it('向上懒加载的历史消息同样挂载操作栏到时间栏', async () => {
    await renderer.prependMessage('较早的消息', true);
    const timeRow = firstMessage().querySelector('.message-time');
    expect(timeRow?.querySelector('.message-actions')).not.toBeNull();
    expect(timeRow?.querySelectorAll('.message-action-btn')).toHaveLength(2);
  });

  it('触屏长按消息后显示操作栏', async () => {
    vi.useFakeTimers();
    try {
      await renderer.renderMessage('长按测试', false, null, null, undefined, undefined, false);
      const message = firstMessage();
      const pointerDown = new Event('pointerdown');
      Object.defineProperties(pointerDown, {
        pointerType: { value: 'touch' }, clientX: { value: 20 }, clientY: { value: 30 },
      });
      message.dispatchEvent(pointerDown);
      expect(message.classList.contains('message-actions-visible')).toBe(false);
      vi.advanceTimersByTime(500);
      expect(message.classList.contains('message-actions-visible')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('删除按钮调用持久化回调，成功后移除对应消息块', async () => {
    const onDelete = vi.fn(async () => true);
    renderer.setMessageActions({ onDelete });
    await renderer.renderMessage(
      '待删除消息', true, null, null, undefined, undefined, false,
      undefined, 123, undefined, undefined, undefined, true, 'msg:stable',
    );
    const message = firstMessage();
    (message.querySelector('.message-action-delete') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(onDelete).toHaveBeenCalledWith(
      'user', '待删除消息', 123, 'msg:stable',
    ));
    await vi.waitFor(() => expect(document.querySelector('#chatContainer .message')).toBeNull());
  });

  it('删除按钮使用绑定的原始 content/messageId，而不是渲染后的 innerText', async () => {
    const onDelete = vi.fn(async () => true);
    renderer.setMessageActions({ onDelete });
    await renderer.renderMessage(
      '原始内容', false, null, null, undefined, undefined, false,
      undefined, 456, undefined, undefined, undefined, true, 'msg:stable',
    );
    const message = firstMessage();
    const content = message.querySelector<HTMLElement>('.message-content')!;
    content.innerHTML = '<p>渲染后内容</p><div>附件卡片</div>';
    (message.querySelector('.message-action-delete') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(onDelete).toHaveBeenCalledWith(
      'assistant', '原始内容', 456, 'msg:stable',
    ));
  });

  it('删除失败时不移除消息块', async () => {
    const onDelete = vi.fn(async () => false);
    renderer.setMessageActions({ onDelete });
    await renderer.renderMessage('删除失败消息', true, null, null, undefined, undefined, false);
    (firstMessage().querySelector('.message-action-delete') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(onDelete).toHaveBeenCalled());
    expect(document.querySelector('#chatContainer .message')).not.toBeNull();
  });

  it('流式消息进行中不显示删除按钮，定稿后绑定稳定标识', async () => {
    const onDelete = vi.fn(async () => true);
    renderer.setMessageActions({ onDelete });
    expect(renderer.beginStreamingMessage()).toBe(true);
    renderer.appendStreamingMessage('流式');
    const streamingDelete = firstMessage().querySelector<HTMLButtonElement>('.message-action-delete');
    expect(streamingDelete).not.toBeNull();
    expect(streamingDelete?.disabled).toBe(true);
    await renderer.finishStreamingMessage('流式定稿', undefined, undefined, undefined, undefined, 789, 'msg:stream');
    const message = firstMessage();
    expect(message.dataset['messageId']).toBe('msg:stream');
    expect(message.dataset['messageContent']).toBe('流式定稿');
    expect(message.dataset['messageTimestamp']).toBe('789');
    expect(message.querySelector('.message-action-delete')).not.toBeNull();
    (message.querySelector('.message-action-delete') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(onDelete).toHaveBeenCalledWith(
      'assistant', '流式定稿', 789, 'msg:stream',
    ));
  });

  it('prependMessage（历史/懒加载）同样显示「聊天」徽章', async () => {
    await renderer.prependMessage('聊点什么吧', false, null, null,
      undefined, undefined, undefined, undefined, 'chat');
    expect(firstMessage().querySelector('.intent-badge')?.textContent).toBe('聊天');
  });

  it('prependMessage 功能意图仍显示中文徽章', async () => {
    await renderer.prependMessage('功能消息', false, 'query_player', null);
    expect(firstMessage().querySelector('.intent-badge')?.textContent).toBe('查询棋手');
  });
});

describe('AssistantRenderer.renderPluginTrace（过程日志，纯展示）', () => {
  let renderer: AssistantRenderer;

  beforeEach(() => {
    document.body.innerHTML = '<div id="chatContainer"></div>';
    Element.prototype.scrollIntoView = vi.fn();
    renderer = new AssistantRenderer();
  });

  const steps = [
    { source: 'plugin' as const, attempt: 1, phase: 'decision', ok: true, detail: '第 1 次决策：调用模型' },
    { source: 'plugin' as const, attempt: 1, phase: 'sandbox', ok: false, detail: '试算失败 TypeError', code: 'function rank(p){ return p }' },
    { source: 'plugin' as const, attempt: 2, phase: 'sandbox', ok: true, detail: '试算通过' },
  ];

  it('空 trace 不渲染任何 DOM', async () => {
    await renderer.renderPluginTrace([]);
    expect(document.querySelectorAll('.plugin-trace')).toHaveLength(0);
  });

  it('默认折叠，标题显示成功数与失败数', async () => {
    await renderer.renderPluginTrace(steps);
    const details = document.querySelector('details.plugin-trace__details') as HTMLDetailsElement;
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent).toContain('✓2');
    expect(details.querySelector('summary')?.textContent).toContain('✗1');
    expect(document.querySelectorAll('.plugin-trace__step')).toHaveLength(3);
  });

  it('每条步骤文本用 textContent，失败步有标记', async () => {
    await renderer.renderPluginTrace(steps);
    const rows = document.querySelectorAll('.plugin-trace__step');
    expect(rows[0]!.querySelector('.plugin-trace__detail')?.textContent).toBe('第 1 次决策：调用模型');
    expect(rows[0]!.querySelector('.plugin-trace__flag')?.textContent).toBe('✓');
    expect(rows[1]!.className).toContain('plugin-trace__step--fail');
    expect(rows[1]!.querySelector('.plugin-trace__flag')?.textContent).toBe('✗');
    expect(rows[1]!.querySelector('.plugin-trace__tag')?.textContent).toContain('插件 · 第 1 轮 · sandbox');
  });

  it('代码可展开、完整源码在 <pre> 里、复制按钮带原文', async () => {
    await renderer.renderPluginTrace(steps);
    const codeDetails = document.querySelector('details.plugin-trace__code') as HTMLDetailsElement;
    expect(codeDetails).not.toBeNull();
    expect(codeDetails.open).toBe(false);
    expect(codeDetails.querySelector('summary')?.textContent).toBe('查看本轮代码');
    expect(codeDetails.querySelector('pre')?.textContent).toBe('function rank(p){ return p }');
    const copyBtn = codeDetails.querySelector('button.copy-btn') as HTMLButtonElement;
    expect(copyBtn.getAttribute('data-copy')).toBe('function rank(p){ return p }');
    expect(copyBtn.getAttribute('data-bound')).toBe('true');
  });

  it('LLM 产出的 HTML/脚本注入只作为文本，不产生元素', async () => {
    const evil = [{ source: 'plugin' as const, attempt: 1, phase: 'decision', ok: false,
      detail: '<img src=x onerror=alert(1)>', code: '<script>alert(2)</script>' }];
    await renderer.renderPluginTrace(evil);
    expect(document.querySelector('.plugin-trace img')).toBeNull();
    expect(document.querySelector('.plugin-trace script')).toBeNull();
    expect(document.querySelector('.plugin-trace__detail')?.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(document.querySelector('.plugin-trace__pre')?.textContent).toBe('<script>alert(2)</script>');
  });

  it('不写会话历史：只往 chatContainer 追加块，不产生 .message', async () => {
    await renderer.renderPluginTrace(steps);
    expect(document.querySelectorAll('#chatContainer .message')).toHaveLength(0);
    expect(document.querySelectorAll('#chatContainer .plugin-trace')).toHaveLength(1);
  });
});

describe('AssistantRenderer 实时过程日志（逐步输出）', () => {
  let renderer: AssistantRenderer;

  beforeEach(() => {
    document.body.innerHTML = '<div id="chatContainer"></div>';
    Element.prototype.scrollIntoView = vi.fn();
    renderer = new AssistantRenderer();
  });

  const step = (over: Partial<{ attempt: number; phase: string; ok: boolean; detail: string; code: string; toolName: string }> = {}) => ({
    source: 'plugin' as const, attempt: 1, phase: 'decision', ok: true, detail: '调用模型', ...over,
  });

  it('begin 立即插入过程块且进行中默认展开，标题带「进行中」', () => {
    expect(renderer.beginPluginTrace()).toBe(true);
    const details = document.querySelector('details.plugin-trace__details') as HTMLDetailsElement;
    expect(details).not.toBeNull();
    expect(details.open).toBe(true);
    expect(details.querySelector('summary')?.textContent).toContain('进行中');
    expect(document.querySelectorAll('.plugin-trace__step')).toHaveLength(0);
  });

  it('过程块顶部提供独立的升级按钮，点击只发出用户请求、不切换折叠状态', () => {
    const onTaskUpgrade = vi.fn();
    renderer.beginPluginTrace('访问过程', onTaskUpgrade);
    const details = document.querySelector('details.plugin-trace__details') as HTMLDetailsElement;
    const button = document.querySelector<HTMLButtonElement>('.plugin-trace__upgrade')!;
    expect(button).not.toBeNull();
    expect(button.textContent).toBe('☷');
    button.click();
    expect(onTaskUpgrade).toHaveBeenCalledOnce();
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('☷');
    expect(button.classList.contains('is-active')).toBe(true);
    expect(button.title).toContain('等待模型生成并保存计划');
    renderer.appendPluginTraceStep(step({ phase: 'observe', detail: 'web_fetch：正在执行…' }));
    renderer.updateLastPluginTraceStep(step({ phase: 'observe', detail: '用户已授权升级，等待模型生成并保存完整任务计划' }));
    expect(button.textContent).toBe('☷');
    renderer.appendPluginTraceStep(step({ phase: 'observe', toolName: 'task_plan_save', detail: '创建并切换当前任务 查询网页标题' }));
    expect(button.textContent).toBe('☷');
    expect(button.classList.contains('is-active')).toBe(true);
    expect(button.title).toBe('任务计划已生成并保存');
    expect(details.open).toBe(true);
  });

  it('append 逐步增加行、标题实时更新步数，无需等结束', () => {
    renderer.beginPluginTrace();
    renderer.appendPluginTraceStep(step({ detail: '第 1 步' }));
    expect(document.querySelectorAll('.plugin-trace__step')).toHaveLength(1);
    expect(document.querySelector('.plugin-trace__summary')?.textContent).toContain('✓1');
    renderer.appendPluginTraceStep(step({ attempt: 2, phase: 'sandbox', ok: false, detail: '试算失败' }));
    expect(document.querySelectorAll('.plugin-trace__step')).toHaveLength(2);
    expect(document.querySelector('.plugin-trace__summary')?.textContent).toContain('✓1');
    expect(document.querySelector('.plugin-trace__summary')?.textContent).toContain('✗1');
    expect(document.querySelectorAll('.plugin-trace__step.plugin-trace__step--fail')).toHaveLength(1);
  });

  it('执行中步骤可原位更新为完成结果，不增加步骤计数', () => {
    renderer.beginPluginTrace();
    renderer.appendPluginTraceStep(step({ detail: 'kv_write：正在执行…', phase: 'observe', status: 'running' }));
    expect(document.querySelector('.plugin-trace__step .plugin-trace__flag')?.textContent).toBe('…');
    renderer.updateLastPluginTraceStep(step({ detail: 'kv_write：写入完成', phase: 'observe' }));
    expect(document.querySelectorAll('.plugin-trace__step')).toHaveLength(1);
    expect(document.querySelector('.plugin-trace__detail')?.textContent).toBe('kv_write：写入完成');
    expect(document.querySelector('.plugin-trace__step .plugin-trace__flag')?.textContent).toBe('✓');
    expect(document.querySelector('.plugin-trace__summary')?.textContent).toContain('✓1');
  });

  it('点击访问步骤打开详情弹层，工具完成后弹层内容同步更新', () => {
    renderer.beginPluginTrace('访问过程');
    renderer.appendPluginTraceStep(step({
      phase: 'observe', detail: 'web_fetch：正在执行…', status: 'running',
      toolName: 'web_fetch', arguments: '{"url":"https://example.com"}',
    }));
    (document.querySelector('.plugin-trace__step') as HTMLElement).click();
    const modal = document.getElementById('pluginTraceDetailModal')!;
    expect(modal.classList.contains('is-open')).toBe(true);
    expect(modal.querySelector('[data-trace-detail-arguments]')?.textContent).toContain('https://example.com');
    renderer.updateLastPluginTraceStep(step({
      phase: 'observe', detail: 'web_fetch：读取完成',
      toolName: 'web_fetch', arguments: '{"url":"https://example.com"}',
      observation: '页面标题：Example Domain', durationMs: 1250,
    }));
    expect(modal.querySelector('[data-trace-detail-status]')?.textContent).toContain('1.25 秒');
    expect(modal.querySelector('[data-trace-detail-result]')?.textContent).toContain('Example Domain');
  });

  it('详情弹层可在当前过程块内上一条/下一条切换，首末条按钮禁用', () => {
    renderer.beginPluginTrace('访问过程');
    renderer.appendPluginTraceStep(step({ phase: 'decision', detail: '第 1 步：决策' }));
    renderer.appendPluginTraceStep(step({ phase: 'observe', detail: '第 2 步：读取', toolName: 'web_fetch' }));
    renderer.appendPluginTraceStep(step({ phase: 'sandbox', detail: '第 3 步：试算' }));
    const rows = document.querySelectorAll<HTMLElement>('.plugin-trace__step');
    rows[1]!.click();
    const modal = document.getElementById('pluginTraceDetailModal')!;
    const prev = modal.querySelector<HTMLButtonElement>('[data-trace-detail-prev]')!;
    const next = modal.querySelector<HTMLButtonElement>('[data-trace-detail-next]')!;
    const position = modal.querySelector<HTMLElement>('[data-trace-detail-position]')!;
    expect(modal.classList.contains('is-open')).toBe(true);
    expect(position.textContent).toBe('2 / 3');
    expect(prev.disabled).toBe(false);
    expect(next.disabled).toBe(false);
    expect(modal.querySelector('[data-trace-detail-description]')?.textContent).toBe('第 2 步：读取');
    prev.click();
    expect(position.textContent).toBe('1 / 3');
    expect(prev.disabled).toBe(true);
    expect(modal.querySelector('[data-trace-detail-description]')?.textContent).toBe('第 1 步：决策');
    next.click();
    next.click();
    expect(position.textContent).toBe('3 / 3');
    expect(next.disabled).toBe(true);
    expect(modal.querySelector('[data-trace-detail-description]')?.textContent).toBe('第 3 步：试算');
  });

  it('只有一条步骤时详情弹层两个翻页按钮都禁用', () => {
    renderer.beginPluginTrace('访问过程');
    renderer.appendPluginTraceStep(step({ detail: '唯一一步' }));
    (document.querySelector('.plugin-trace__step') as HTMLElement).click();
    const modal = document.getElementById('pluginTraceDetailModal')!;
    expect(modal.querySelector<HTMLButtonElement>('[data-trace-detail-prev]')!.disabled).toBe(true);
    expect(modal.querySelector<HTMLButtonElement>('[data-trace-detail-next]')!.disabled).toBe(true);
    expect(modal.querySelector('[data-trace-detail-position]')?.textContent).toBe('1 / 1');
  });

  it('翻页后执行中步骤完成，翻回仍显示最新结果', () => {
    renderer.beginPluginTrace('访问过程');
    renderer.appendPluginTraceStep(step({ phase: 'decision', detail: '第 1 步：决策' }));
    renderer.appendPluginTraceStep(step({
      phase: 'observe', detail: 'web_fetch：正在执行…', status: 'running',
      toolName: 'web_fetch', arguments: '{"url":"https://example.com"}',
    }));
    const rows = document.querySelectorAll<HTMLElement>('.plugin-trace__step');
    rows[1]!.click();
    const modal = document.getElementById('pluginTraceDetailModal')!;
    const prev = modal.querySelector<HTMLButtonElement>('[data-trace-detail-prev]')!;
    const next = modal.querySelector<HTMLButtonElement>('[data-trace-detail-next]')!;
    prev.click();
    renderer.updateLastPluginTraceStep(step({
      phase: 'observe', detail: 'web_fetch：读取完成', toolName: 'web_fetch',
      arguments: '{"url":"https://example.com"}', observation: '页面标题：Example Domain', durationMs: 1250,
    }));
    next.click();
    expect(modal.querySelector('[data-trace-detail-status]')?.textContent).toContain('1.25 秒');
    expect(modal.querySelector('[data-trace-detail-result]')?.textContent).toContain('Example Domain');
  });

  it('详情弹层切换步骤后内容区回到顶部', () => {
    renderer.beginPluginTrace('访问过程');
    renderer.appendPluginTraceStep(step({ detail: '第 1 步' }));
    renderer.appendPluginTraceStep(step({ detail: '第 2 步' }));
    (document.querySelector('.plugin-trace__step') as HTMLElement).click();
    const modal = document.getElementById('pluginTraceDetailModal')!;
    const body = modal.querySelector<HTMLElement>('.plugin-trace-modal__body')!;
    body.scrollTop = 120;
    modal.querySelector<HTMLButtonElement>('[data-trace-detail-next]')!.click();
    expect(body.scrollTop).toBe(0);
  });

  it('详情弹层翻页范围不跨过程块，且动态文本仍只作文本', () => {
    renderer.beginPluginTrace('第一轮');
    renderer.appendPluginTraceStep(step({ detail: '第一轮第 1 步' }));
    renderer.appendPluginTraceStep(step({ detail: '第一轮第 2 步' }));
    renderer.finishPluginTrace(true);
    renderer.beginPluginTrace('第二轮');
    renderer.appendPluginTraceStep(step({ detail: '<img src=x onerror=alert(1)>' }));
    const secondRows = document.querySelectorAll<HTMLElement>('.plugin-trace')[1]!.querySelectorAll<HTMLElement>('.plugin-trace__step');
    secondRows[0]!.click();
    const modal = document.getElementById('pluginTraceDetailModal')!;
    expect(modal.querySelector('[data-trace-detail-position]')?.textContent).toBe('1 / 1');
    expect(modal.querySelector('[data-trace-detail-description]')?.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(modal.querySelector('img')).toBeNull();
  });

  it('实时追加的代码步骤也带完整源码与复制按钮', () => {
    renderer.beginPluginTrace();
    renderer.appendPluginTraceStep(step({ phase: 'llm', code: 'function rank(p){return p}' }));
    expect(document.querySelector('.plugin-trace__pre')?.textContent).toBe('function rank(p){return p}');
    expect(document.querySelector('.plugin-trace__code button.copy-btn')?.getAttribute('data-copy'))
      .toBe('function rank(p){return p}');
    expect(document.querySelector('.plugin-trace__code button.copy-btn')?.getAttribute('data-bound'))
      .toBe('true');
  });

  it('finish 后折叠、去掉「进行中」、标记完成', () => {
    renderer.beginPluginTrace();
    renderer.appendPluginTraceStep(step());
    renderer.finishPluginTrace(true);
    const details = document.querySelector('details.plugin-trace__details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    const title = document.querySelector('.plugin-trace__summary')?.textContent ?? '';
    expect(title).toContain('完成');
    expect(title).not.toContain('进行中');
    expect(document.querySelector('.plugin-trace')?.className).not.toContain('plugin-trace--failed');
  });

  it('用户结束响应时标记「已结束」，不误标为失败', () => {
    renderer.beginPluginTrace('访问过程');
    renderer.appendPluginTraceStep(step());
    renderer.finishPluginTrace(true, true);
    expect(document.querySelector('.plugin-trace__summary')?.textContent).toContain('已结束');
    expect(document.querySelector('.plugin-trace')?.className).toContain('plugin-trace--cancelled');
    expect(document.querySelector('.plugin-trace')?.className).not.toContain('plugin-trace--failed');
  });

  it('finish(false) 标失败态；纯闲聊未 begin 时 append/finish 都安全', () => {
    renderer.beginPluginTrace();
    renderer.finishPluginTrace(false);
    expect(document.querySelector('.plugin-trace')?.className).toContain('plugin-trace--failed');
    // 没开过程块时静默忽略，不抛错
    expect(() => renderer.appendPluginTraceStep(step())).not.toThrow();
    expect(() => renderer.finishPluginTrace(true)).not.toThrow();
  });

  it('过程块插在 typing 指示器之前，主回复仍在过程块之后', () => {
    renderer.showTyping();
    renderer.beginPluginTrace();
    const children = [...document.getElementById('chatContainer')!.children];
    const traceIdx = children.findIndex((c) => c.className === 'plugin-trace');
    const typingIdx = children.findIndex((c) => c.id === 'typingIndicator');
    expect(traceIdx).toBeGreaterThanOrEqual(0);
    expect(typingIdx).toBeGreaterThanOrEqual(0);
    expect(traceIdx).toBeLessThan(typingIdx);
  });

  it('过程步骤追加/更新时过程块滚到底部，同时保持「正在准备回复」可见', () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    renderer.showTyping();
    scrollIntoView.mockClear();
    renderer.beginPluginTrace('访问过程');
    const typing = document.getElementById('typingIndicator')!;
    const list = document.querySelector<HTMLElement>('.plugin-trace__list')!;
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 480 });
    renderer.appendPluginTraceStep(step({ detail: 'web_fetch：正在执行…', status: 'running' }));
    expect(list.scrollTop).toBe(480);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.instances[0]).toBe(typing);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'smooth', block: 'end' });

    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 720 });
    renderer.updateLastPluginTraceStep(step({ detail: 'web_fetch：读取完成' }));
    expect(list.scrollTop).toBe(720);
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(scrollIntoView.mock.instances[1]).toBe(typing);
    expect(document.querySelector('.plugin-trace__step')!.contains(typing)).toBe(false);
  });

  it('文件生成进度存在时，过程步骤更新优先保持进度提示条可见', () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    renderer.showTyping();
    renderer.showOutputProgress('正在生成 试题.md · 1,286 字');
    scrollIntoView.mockClear();
    renderer.beginPluginTrace('访问过程');
    const progress = document.getElementById('outputProgressIndicator')!;
    renderer.appendPluginTraceStep(step());
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.instances[0]).toBe(progress);
  });

  it('没有等待提示条时，过程步骤更新仍回退滚动到步骤行', () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    renderer.beginPluginTrace('访问过程');
    renderer.appendPluginTraceStep(step());
    const row = document.querySelector('.plugin-trace__step')!;
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.instances[0]).toBe(row);
  });

  it('用户折叠过程块后，步骤更新不再自动滚动', () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    renderer.showTyping();
    renderer.beginPluginTrace('访问过程');
    const list = document.querySelector<HTMLElement>('.plugin-trace__list')!;
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 480 });
    (document.querySelector('details.plugin-trace__details') as HTMLDetailsElement).open = false;
    scrollIntoView.mockClear();
    renderer.appendPluginTraceStep(step());
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(list.scrollTop).toBe(0);
  });

  it('连续两轮：第二次 begin 会先收尾上一轮，不残留「进行中」', () => {
    renderer.beginPluginTrace();
    renderer.appendPluginTraceStep(step());
    renderer.beginPluginTrace();
    const titles = [...document.querySelectorAll('.plugin-trace__summary')].map((s) => s.textContent ?? '');
    expect(titles[0]).toContain('完成');
    expect(titles[0]).not.toContain('进行中');
    expect(titles[1]).toContain('进行中');
    expect(document.querySelectorAll('.plugin-trace')).toHaveLength(2);
  });

  it('实时步骤里的 HTML/脚本注入仍只作文本', () => {
    renderer.beginPluginTrace();
    renderer.appendPluginTraceStep(step({ detail: '<img src=x onerror=alert(1)>', code: '<script>alert(2)</script>' }));
    expect(document.querySelector('.plugin-trace img')).toBeNull();
    expect(document.querySelector('.plugin-trace script')).toBeNull();
    expect(document.querySelector('.plugin-trace__detail')?.textContent).toBe('<img src=x onerror=alert(1)>');
  });
});


/**
 * 用户消息气泡里「复制 URL」卡片的边界回归
 *
 * 场景：用户先贴一个链接，紧接着用中文问问题（中间没有空格）。
 * 旧正则 /(?:https?|lib|katago):\/\/[^\s]+/ 以空白为唯一边界，会把整段
 * 中文问句吞进 URL，复制按钮的 data-copy 于是带上问句。
 *
 * 新规则：http(s) 按 RFC 3986 允许的 ASCII 字符切，非 ASCII（汉字/中文标点）
 * 自动成为边界；lib:// / katago:// 伪协议沿用原行为。
 */
describe('AssistantRenderer 用户消息 URL 复制边界', () => {
  let renderer: AssistantRenderer;

  beforeEach(() => {
    document.body.innerHTML = '<div id="chatContainer"></div>';
    Element.prototype.scrollIntoView = vi.fn();
    renderer = new AssistantRenderer();
  });

  afterEach(() => { vi.restoreAllMocks(); });

  /** 取用户消息里第一张 URL 卡片的「复制」按钮 data-copy。
   *  每次断言独立渲染：先清空容器，避免同 it 内多次调用累积旧消息。 */
  const copiedUrl = async (text: string): Promise<string | null> => {
    document.getElementById('chatContainer')!.innerHTML = '';
    await renderer.renderMessage(text, true, null, null, undefined, undefined, false);
    const btn = document.querySelector('#chatContainer .url-card button.copy-btn');
    return btn?.getAttribute('data-copy') ?? null;
  };

  it('复现：链接后紧跟中文问句（无空格）→ 只复制 URL，不带问句', async () => {
    const url = 'https://example.com/article';
    expect(await copiedUrl(`${url}这个网页讲了什么`)).toBe(url);
    expect(await copiedUrl(`${url}，请归纳一下`)).toBe(url);
    expect(await copiedUrl(`${url}。谢谢`)).toBe(url);
  });

  it('链接后有空格的普通写法仍正常', async () => {
    const url = 'https://example.com/article';
    expect(await copiedUrl(`${url} 这个网页讲了什么`)).toBe(url);
  });

  it('合法 URL 的 path / query / fragment / percent-encode 不被切断', async () => {
    // 全部是 RFC 3986 合法 ASCII（中文已 percent-encode），应完整复制
    const cases = [
      'https://example.com/a/b?x=1&y=2#frag',
      'https://example.com/%E4%B8%AD%E6%96%87?q=%E6%9F%AF%E6%B4%81',
      'https://example.com/a_b-c~d/e.f',
    ];
    for (const url of cases) {
      expect(await copiedUrl(url)).toBe(url);
    }
  });

  it('一句话里多个链接 + 中文提问，各自成卡片且都不带问句', async () => {
    await renderer.renderMessage(
      '对比 https://a.com/1 和 https://b.com/2 这两个哪个好',
      true, null, null, undefined, undefined, false,
    );
    const copies = Array.from(
      document.querySelectorAll('#chatContainer .url-card button.copy-btn'),
    ).map((b) => b.getAttribute('data-copy'));
    expect(copies).toEqual(['https://a.com/1', 'https://b.com/2']);
  });

  it('lib:// / katago:// 伪协议沿用原行为，复制完整串', async () => {
    expect(await copiedUrl('lib://life-and-death/abcdef0123456789abcdef0123456789 这题怎么做'))
      .toBe('lib://life-and-death/abcdef0123456789abcdef0123456789');
    expect(await copiedUrl('katago://date/2026-11-12 讲讲这盘'))
      .toBe('katago://date/2026-11-12');
  });

  it('只有协议头没有主体时不生成 URL 卡片', async () => {
    expect(await copiedUrl('https:// 这个不完整')).toBeNull();
  });
});


/**
 * 回归（2026-11-16 用户实测）：聊天页在 /assistant/ 下，宿主注入的站内绝对路径
 * 若按相对段拼接会变成 /assistant/puzzle/index.html；且带 & 的 query 必须原样
 * 保留。actionUrl 通道用 createElement('a') + href 赋值，不经过 marked/safeReply，
 * 所以 href 里是字面 &，URLSearchParams 能正确解出 type/difficulty。
 */
describe('AssistantRenderer 的 actionUrl 宿主注入链接', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="chatContainer"></div>';
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('站内绝对路径 + query 原样渲染成可点的 <a>，参数不丢', async () => {
    const renderer = new AssistantRenderer();
    const realPath = '/puzzle/index.html?type=%E5%AE%98%E5%AD%90&difficulty=3K';
    await renderer.renderMessage('官子题要点是抢先手收束。', false, null, null,
      realPath, '做3K官子题', false);
    const a = document.querySelector('#chatContainer a.action-btn') as HTMLAnchorElement;
    expect(a).not.toBeNull();
    expect(a.textContent).toBe('做3K官子题');
    expect(a.getAttribute('href')).toBe(realPath);
    expect(a.getAttribute('href')).not.toContain('&amp;');
    const params = new URL(a.getAttribute('href')!, 'https://x.com').searchParams;
    expect(params.get('type')).toBe('官子');
    expect(params.get('difficulty')).toBe('3K');
  });

  it('回复文本里没有链接时，模型回复仍正常渲染（两者互不干扰）', async () => {
    const renderer = new AssistantRenderer();
    await renderer.renderMessage('随便聊两句。', false, null, null,
      undefined, undefined, false);
    expect(document.querySelector('#chatContainer a.action-btn')).toBeNull();
  });
});
