import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { isProxyCommand, handleProxyCommand } from '../ProxyCommand';
import { loadWebProxyOverride, wrapWithRemoteProxy } from '../../../infrastructure/config/WebProxyOverride';

function installMemoryLocalStorage(): void {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, String(value)); },
    removeItem: (key: string) => { store.delete(key); },
  });
}
function makeDeps() {
  const rendered: string[] = [];
  return { rendered, deps: { renderMessage: async (content: string) => { rendered.push(content); } } };
}

describe('isProxyCommand', () => {
  it('匹配主命令，大小写不敏感', () => {
    expect(isProxyCommand('/proxy https://x.com')).toBe(true);
    expect(isProxyCommand('/PROXY status')).toBe(true);
    expect(isProxyCommand('  /proxy reset  ')).toBe(true);
  });
  it('不匹配其它命令', () => {
    expect(isProxyCommand('/proxy2 x')).toBe(false);
    expect(isProxyCommand('/help')).toBe(false);
  });
});

describe('handleProxyCommand', () => {
  beforeEach(installMemoryLocalStorage);
  afterEach(() => vi.unstubAllGlobals());

  it('非 /proxy 返回 false', async () => {
    const { deps } = makeDeps();
    expect(await handleProxyCommand('/help', deps)).toBe(false);
  });

  it('纯 Web、Android 和 Windows 使用同一个 localStorage 配置', async () => {
    const { rendered, deps } = makeDeps();
    for (const environment of ['web', 'android', 'windows']) {
      if (environment === 'android') vi.stubGlobal('navigator', { userAgent: 'Mozilla WeiqiApp/1.0' });
      if (environment === 'windows') vi.stubGlobal('window', { electronAPI: { isDesktop: true } });
      await handleProxyCommand('/proxy https://MY.Proxy.DEV/V1', deps);
      expect(loadWebProxyOverride()).toBe('https://MY.Proxy.DEV/V1');
      expect(wrapWithRemoteProxy('https://llm.example/v1/chat/completions')).toBe(
        `https://MY.Proxy.DEV/V1/?url=${encodeURIComponent('https://llm.example/v1/chat/completions')}`,
      );
    }
    expect(rendered.at(-1)).toContain('纯 Web、Windows 和 Android 共用');
  });

  it('/proxy 与 /proxy status 显示当前状态', async () => {
    const { rendered, deps } = makeDeps();
    await handleProxyCommand('/proxy', deps);
    expect(rendered.at(-1)).toContain('尚未指定代理地址');
    await handleProxyCommand('/proxy status', deps);
    expect(rendered.at(-1)).toContain('尚未指定代理地址');
  });

  it('非法 URL 不写入、给出错误提示', async () => {
    const { rendered, deps } = makeDeps();
    await handleProxyCommand('/proxy ftp://x.com', deps);
    expect(loadWebProxyOverride()).toBeNull();
    expect(rendered.at(-1)).toContain('设置失败');
  });

  it('带空格的参数被拒绝', async () => {
    const { rendered, deps } = makeDeps();
    await handleProxyCommand('/proxy https://x.com extra', deps);
    expect(loadWebProxyOverride()).toBeNull();
    expect(rendered.at(-1)).toContain('不能包含空格');
  });

  it('/proxy reset 清除共享覆盖值', async () => {
    const { rendered, deps } = makeDeps();
    await handleProxyCommand('/proxy https://x.com', deps);
    expect(loadWebProxyOverride()).toBe('https://x.com');
    await handleProxyCommand('/proxy reset', deps);
    expect(loadWebProxyOverride()).toBeNull();
    expect(rendered.at(-1)).toContain('已清除');
  });
});
