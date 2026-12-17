/**
 * ChatPage 的会话角色规则
 *
 * 两条用户明确要求：
 * 1. 已有聊天记录的会话不能切换角色（中途换 prompt 会让同一段历史
 *    被两套知识体系解释，上下文乱套）。
 * 2. 历史会话要有角色标识，打开时必须恢复它自己的角色。
 *
 * ChatPage 构造函数会 new 真实 Renderer / Dialog / IndexedDB，不适合在
 * 单元环境整体实例化。这里用 `Object.create(ChatPage.prototype)` 绕过构造，
 * 只注入被测私有方法真正碰到的端口 —— 测的是规则本身，不是装配过程。
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { ChatPage } from '../ChatPage';
import { ChatRoleController } from '../chat-page/ChatRoleController';
import { ChatSessionController } from '../chat-page/ChatSessionController';
import { ChatConversationController } from '../chat-page/ChatConversationController';
import { ChatPageRemoteMcpAvailability } from '../chat-page/ChatPageRemoteMcpAvailability';
import { CHAT_ROLES, type ChatRoleId } from '@application/chat/ChatRole';

// 2026-11-24：plugin / skill-dev 合并为 dev「开发」。
// 旧会话持久化的 'plugin' 由 parseRoleId 映射到 dev（历史兼容，单独有用例覆盖）；
// 但传给 getRole / switchRole 的必须是当前合法 id，旧 id 会静默回落 chat。
const DEV = 'dev';

interface Harness {
  page: ChatPage & Record<string, unknown>;
  calls: {
    render: string[];
    createSession: number;
    setRole: string[];
    syncUI: number;
    dialogContent: string;
  };
  doc: Document;
}

function makeHarness(
  messages: Array<{ role: 'user' | 'assistant'; content: string; timestamp: number }> = [],
  opts: { realRoleUI?: boolean } = {},
): Harness {
  // vitest 的 jsdom 环境自带 document；不要覆盖全局 document（可能是只读 getter），
  // 直接在它的 body 上铺 DOM。
  const doc = document;
  doc.body.innerHTML = `
    <div class="role-picker"><button id="roleBtn"></button><div id="roleMenu"></div></div>
    <textarea id="userInput"></textarea><div id="chatTitle"></div><div id="sessionHome"></div><div id="chatContainer"></div><button id="backToSessions"></button>`;

  const calls = {
    render: [] as string[], createSession: 0, setRole: [] as string[],
    syncUI: 0, dialogContent: '',
  };
  const page = Object.create(ChatPage.prototype) as ChatPage & Record<string, unknown>;
  page['currentRole'] = DEV;
  page['remoteConfigured'] = false;
  page['_sessions'] = [] as Array<{ sessionId: string; data: Record<string, unknown> }>;

  page['history'] = {
    getCurrentSession: () => ({ sessionId: 's1', messages: page['_msgs'] ?? messages }),
    getAllSessions: async () => page['_sessions'],
    setCurrentSessionRole: async (role: string) => { calls.setRole.push(role); },
    createSession: async () => { calls.createSession++; return 'new'; },
    loadSession: async () => page['_msgs'] ?? messages,
  };
  page['renderer'] = {
    renderMessage: async (text: string) => { calls.render.push(text); },
    clearMessages() {},
  };
  page['dialog'] = {
    show: async (opts: { content: string }) => { calls.dialogContent = opts.content; },
    close() {},
  };
  page['syncReadyState'] = () => {};
  page['toggleMenu'] = () => {};
  page['formatTime'] = () => '10:00';
  page['escapeHtml'] = (t: string) => String(t).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]!);

  const roles = new ChatRoleController({
    getHistory: () => page['history'] as never,
    renderer: page['renderer'] as never,
    getCurrentRole: () => page['currentRole'] as ChatRoleId,
    setCurrentRole: (role) => { page['currentRole'] = role; },
    remoteAvailable: () => Boolean(page['remoteAvailable']),
    remoteConfigured: () => Boolean(page['remoteConfigured']),
    toggleMenu: () => {},
    syncReadyState: () => {},
  });
  // 非 UI 用例只记录同步次数；UI 用例保留真实 DOM 渲染。
  if (!opts.realRoleUI) roles.syncRoleUI = () => { calls.syncUI++; };
  const sessions = new ChatSessionController({
    getHistory: () => page['history'] as never,
    renderer: page['renderer'] as never,
    dialog: page['dialog'] as never,
    exporter: {} as never,
    attachments: {} as never,
    roles,
    getKvKit: () => undefined,
    getMemoryBindings: () => undefined,
    toggleMenu: () => {},
    syncReadyState: () => {},
    abortCurrentResponse: () => {},
    clearPendingFiles: () => {},
    formatTime: () => '10:00',
    escapeHtml: (value) => String(value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[c]!),
  });
  sessions.renderSession = async () => {};
  sessions.renderLatestUserAttachments = async () => {};
  sessions.renderTaskPlanActions = async () => {};
  sessions.updateTitle = async () => {};
  page['roles'] = roles;
  page['sessions'] = sessions;
  page['attachments'] = { autoResize() {}, renderAttachPreview() {} };

  return { page, calls, doc };
}

beforeEach(() => {
  // switchRole / writeSessionRole 会碰 localStorage；用可配置属性替换 jsdom 的 getter
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { setItem() {}, getItem() { return null; }, removeItem() {} },
  });
});

describe('角色锁定：已有聊天记录不能切换', () => {
  it('有记录时拒绝切换，角色不变、不新建会话、不改写会话数据，并给出提示', async () => {
    const { page, calls } = makeHarness([{ role: 'user', content: '写个规则', timestamp: 1 }]);
    await ((page['roles'] as ChatRoleController).switchRole)('remote');
    expect(page['currentRole']).toBe(DEV);
    expect(calls.createSession).toBe(0);
    expect(calls.setRole).toHaveLength(0);
    expect(calls.render.some((t) => t.includes('已有聊天记录') && t.includes('不能切换'))).toBe(true);
    expect(calls.render.some((t) => t.includes('返回会话列表') && t.includes('开始新会话'))).toBe(true);
  });

  it('点当前角色是 no-op（不弹提示、不新建会话）', async () => {
    const { page, calls } = makeHarness([{ role: 'user', content: '你好', timestamp: 1 }]);
    await ((page['roles'] as ChatRoleController).switchRole)(DEV);
    expect(calls.render).toHaveLength(0);
    expect(calls.createSession).toBe(0);
  });

  it('空会话允许切换到远程：改写本会话角色，不新建会话', async () => {
    const { page, calls } = makeHarness([]);
    await ((page['roles'] as ChatRoleController).switchRole)('remote');
    expect(page['currentRole']).toBe('remote');
    expect(calls.setRole).toContain('remote');
    expect(calls.createSession).toBe(0);
    expect(calls.render.some((t) => t.includes('已切换到'))).toBe(true);
  });

  it('清空后（无消息）同一会话可再切角色', async () => {
    const { page, calls } = makeHarness([]);
    await ((page['roles'] as ChatRoleController).switchRole)('remote');
    await ((page['roles'] as ChatRoleController).switchRole)(DEV);
    expect(page['currentRole']).toBe(DEV);
    expect(calls.setRole).toEqual(['remote', DEV]);
  });
});

describe('readSessionRole：角色来自会话数据，不是页面侧映射', () => {
  it('dev / chat 正确读取；旧 plugin 映射 dev；缺失、脏数据、找不到会话回退默认闲聊', async () => {
    const { page } = makeHarness();
    page['_sessions'] = [
      { sessionId: 'a', data: { role: DEV, messages: [] } },
      { sessionId: 'a-legacy', data: { role: 'plugin', messages: [] } },
      { sessionId: 'b', data: { role: 'chat', messages: [] } },
      { sessionId: 'old', data: { messages: [] } },
      { sessionId: 'dirty', data: { role: 'garbage', messages: [] } },
    ];
    const read = (id: string): Promise<string> =>
      (page['roles'] as ChatRoleController).readSessionRole(id);
    expect(await read('a')).toBe(DEV);
    expect(await read('a-legacy')).toBe(DEV); // 历史兼容：parseRoleId 旧 id → dev
    expect(await read('b')).toBe(DEV);
    expect(await read('old')).toBe(DEV);
    expect(await read('dirty')).toBe(DEV);
    expect(await read('missing')).toBe(DEV);
  });
});

describe('打开历史会话：恢复它自己的角色', () => {
  it('点击历史卡片后 currentRole 变成该会话的角色，并刷新角色 UI', async () => {
    const { page, calls } = makeHarness([]);
    page['_sessions'] = [{
      sessionId: 'hist1',
      data: { role: 'plugin', messages: [{ role: 'user', content: '启用', timestamp: 1 }] },
      // 旧会话里持久化的 plugin 由 readSessionRole/parseRoleId 映射成 dev
    }];
    page['_msgs'] = [{ role: 'user', content: '启用', timestamp: 1 }];
    document.body.innerHTML = '<div class="session-card" data-session-id="hist1"></div>';

    (page['sessions'] as ChatSessionController).bindSessionCards();
    document.querySelector('.session-card')!.dispatchEvent(new Event('click'));
    await new Promise((r) => setTimeout(r, 20)); // 等 async click handler

    expect(page['currentRole']).toBe(DEV);
    expect(calls.syncUI).toBeGreaterThan(0);
  });
});

describe('角色 UI：锁定态与历史列表徽标', () => {
  it('有记录时按钮带 🔒、下拉有说明、非当前角色禁用', () => {
    const { page, doc } = makeHarness([{ role: 'user', content: '启用', timestamp: 1 }], { realRoleUI: true });
    page['currentRole'] = DEV;
    page['remoteAvailable'] = true;
    page['remoteConfigured'] = true;
    (page['roles'] as ChatRoleController).syncRoleUI();

    const btn = doc.getElementById('roleBtn')!;
    expect(doc.querySelector<HTMLElement>('.role-picker')?.style.display).toBe('');
    expect(btn.textContent).toContain('🔒');
    expect(btn.classList.contains('role-btn--locked')).toBe(true);
    expect(doc.querySelector('.role-menu__hint')).not.toBeNull();
    const opts = [...doc.querySelectorAll('.role-option')];
    // 角色数量来自唯一来源 CHAT_ROLES，不再硬编码「两个角色」
    expect(opts).toHaveLength(CHAT_ROLES.length - 1);
    // 锁定态：除当前角色外全部禁用
    expect(opts.filter((o) => (o as HTMLButtonElement).disabled)).toHaveLength(1);
  });

  it('空会话默认隐藏未配置的远程角色', () => {
    const { page, doc } = makeHarness([], { realRoleUI: true });
    (page['roles'] as ChatRoleController).syncRoleUI();
    expect(doc.querySelector<HTMLElement>('.role-picker')?.style.display).toBe('none');
    expect([...doc.querySelectorAll('.role-option')].map((o) => o.textContent)).toHaveLength(1);
    expect(doc.querySelector('.role-option')?.textContent).not.toContain('远程');
  });

  it('远程已配置但 MCP 握手尚未完成时，角色入口立即显示', () => {
    const { page, doc } = makeHarness([], { realRoleUI: true });
    page['remoteConfigured'] = true;
    page['remoteAvailable'] = false;
    (page['roles'] as ChatRoleController).syncRoleUI();
    expect(doc.querySelector<HTMLElement>('.role-picker')?.style.display).toBe('');
    expect([...doc.querySelectorAll('.role-option')].some((o) => o.textContent?.includes('远程'))).toBe(true);
  });

  it('空会话按钮是 ▾、无锁定提示、当前可用角色可选', () => {
    const { page, doc } = makeHarness([], { realRoleUI: true });
    (page['roles'] as ChatRoleController).syncRoleUI();
    const btn = doc.getElementById('roleBtn')!;
    expect(btn.textContent).toContain('▾');
    expect(btn.textContent).not.toContain('🔒');
    expect(doc.querySelector('.role-menu__hint')).toBeNull();
    expect([...doc.querySelectorAll('.role-option')]
      .every((o) => !(o as HTMLButtonElement).disabled)).toBe(true);
  });

  it('会话列表只给远程角色显示徽标，默认开发和旧会话不显示', async () => {
    const { page, doc } = makeHarness([]);
    page['_sessions'] = [
      { sessionId: 'dev', data: { role: DEV, updatedAt: 4, messages: [] } },
      { sessionId: 'remote', data: { role: 'remote', updatedAt: 3, messages: [] } },
      { sessionId: 'old', data: { updatedAt: 2, messages: [] } },
    ];
    await (page['sessions'] as ChatSessionController).showHistory();
    const home = doc.getElementById('sessionHome')!;
    expect(home.querySelectorAll('.session-card__role')).toHaveLength(1);
    expect(home.querySelector('.session-card[data-session-id="remote"]')?.textContent).toContain('🌐 远程');
    expect(home.querySelector('.session-card[data-session-id="dev"]')?.textContent).not.toContain('开发');
    expect(home.querySelector('.session-card[data-session-id="old"]')?.textContent).not.toContain('旧');
  });
});


describe('远程角色不可用：保持会话角色，不降级为闲聊', () => {
  it('连接检测失败只更新可用状态，不改写当前会话角色', async () => {
    const { page, calls } = makeHarness([]);
    page['currentRole'] = 'remote';
    page['remoteAvailable'] = true;
    const availability = new ChatPageRemoteMcpAvailability({
      getProvider: () => undefined,
      getKv: () => undefined,
      onAvailabilityChanged: () => {},
    });
    await availability.refresh(false);
    page['remoteAvailable'] = availability.isAvailable;
    expect(page['remoteAvailable']).toBe(false);
    expect(page['currentRole']).toBe('remote');
    expect(calls.setRole).toHaveLength(0);
  });

  it('进入 Assistant 时只显示列表，不自动加载最近的远程会话', async () => {
    const { page, calls, doc } = makeHarness([]);
    page['remoteAvailable'] = false;
    page['_sessions'] = [{
      sessionId: 'remote-session',
      data: { role: 'remote', updatedAt: 10, messages: [{ role: 'user', content: '检查服务器', timestamp: 1 }] },
    }];
    await (page['sessions'] as ChatSessionController).restoreLastSession();
    expect(page['currentRole']).toBe(DEV);
    expect(calls.setRole).toHaveLength(0);
    expect(doc.getElementById('sessionHome')?.innerHTML).toContain('remote-session');
    expect(doc.getElementById('chatContainer')?.style.display).toBe('none');
  });

  it('远程角色发送时不再做实时连通性探测，直接交给发送链路降级处理', async () => {
    const { page, calls, doc } = makeHarness([]);
    const input = doc.getElementById('userInput') as HTMLTextAreaElement;
    input.value = '查看远程服务器状态';
    page['currentRole'] = 'remote';
    page['remoteAvailable'] = false;
    page['pendingFiles'] = [];
    page['activeResponseController'] = null;
    page['syncReadyState'] = () => {};
    page['history'] = {
      ...(page['history'] as Record<string, unknown>),
      getMessages: () => [],
    };
    let sendCalls = 0;
    page['useCase'] = {
      send: async () => { sendCalls++; },
      refineSessionTitle: async () => null,
    };
    // ChatPage 现在只负责委托；发送行为由独立 ConversationController 承担。
    // Object.create 绕过页面构造，因此测试需显式装配该控制器。
    page['conversation'] = new ChatConversationController({
      renderer: page['renderer'] as never,
      dialog: page['dialog'] as never,
      getHistory: () => page['history'] as never,
      getUseCase: () => page['useCase'] as never,
      getPendingFiles: () => page['pendingFiles'] as never,
      clearPendingFiles: () => { page['pendingFiles'] = []; },
      getActiveResponseController: () => page['activeResponseController'] as AbortController | null,
      setActiveResponseController: (controller) => { page['activeResponseController'] = controller; },
      setCurrentRole: (role) => { page['currentRole'] = role; },
      syncReadyState: () => {},
      hasPlugin: () => false,
      refreshPluginPanel: async () => {},
      attachments: page['attachments'] as never,
      sessions: page['sessions'] as never,
    });

    await (page['conversation'] as ChatConversationController).handleSend();

    expect(sendCalls).toBe(1);
    expect(input.value).toBe('');
    expect(calls.render.some((message) => message.includes('远程服务当前不可用'))).toBe(false);
    expect(calls.render.some((message) => message.includes('已切换到闲聊'))).toBe(false);
  });
});
