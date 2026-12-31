import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { handleProxyCommand } from '../ProxyCommand';
import {
  isWebProxyOverrideEnabled,
  setWebProxyOverrideEnabled,
  loadWebProxyOverride,
  saveWebProxyOverride,
} from '../../../infrastructure/config/WebProxyOverride';

function createDeps() {
  const messages: string[] = [];
  return {
    messages,
    renderMessage: vi.fn(async (content: string) => { messages.push(content); }),
  };
}

describe('handleProxyCommand on/off', () => {
  afterEach(() => vi.unstubAllGlobals());

  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, String(value)); },
      removeItem: (key: string) => { values.delete(key); },
      clear: () => { values.clear(); },
    });
  });

  it('off 停用代理但保留已保存地址，on 恢复原地址', async () => {
    saveWebProxyOverride('https://proxy.example.com');
    const offDeps = createDeps();

    expect(await handleProxyCommand('/proxy off', offDeps)).toBe(true);
    expect(isWebProxyOverrideEnabled()).toBe(false);
    expect(loadWebProxyOverride()).toBe('https://proxy.example.com');
    expect(offDeps.messages.at(-1)).toContain('保留');

    const statusDeps = createDeps();
    await handleProxyCommand('/proxy status', statusDeps);
    expect(statusDeps.messages.at(-1)).toContain('已停用');
    expect(statusDeps.messages.at(-1)).toContain('https://proxy.example.com');

    const onDeps = createDeps();
    await handleProxyCommand('/proxy on', onDeps);
    expect(isWebProxyOverrideEnabled()).toBe(true);
    expect(loadWebProxyOverride()).toBe('https://proxy.example.com');
  });

  it('off 后设置新地址会保存并自动启用', async () => {
    saveWebProxyOverride('https://old.example.com');
    await handleProxyCommand('/proxy off', createDeps());

    const deps = createDeps();
    await handleProxyCommand('/proxy https://new.example.com', deps);
    expect(isWebProxyOverrideEnabled()).toBe(true);
    expect(loadWebProxyOverride()).toBe('https://new.example.com');
    expect(deps.messages.at(-1)).toContain('已设置并启用');
  });

  it('不再支持 /proxy reset', async () => {
    saveWebProxyOverride('https://proxy.example.com');
    const deps = createDeps();
    await handleProxyCommand('/proxy reset', deps);
    expect(loadWebProxyOverride()).toBe('https://proxy.example.com');
    expect(deps.messages.at(-1)).toContain('/proxy <url>');
  });

  it('on/off 多余参数提示用法', async () => {
    const deps = createDeps();
    await handleProxyCommand('/proxy on extra', deps);
    expect(deps.messages.at(-1)).toContain('用法：`/proxy on`');
  });

  it('默认启用且设置地址后自动启用', async () => {
    expect(isWebProxyOverrideEnabled()).toBe(true);
    setWebProxyOverrideEnabled(false);
    await handleProxyCommand('/proxy https://p.example.com', createDeps());
    expect(isWebProxyOverrideEnabled()).toBe(true);
    expect(loadWebProxyOverride()).toBe('https://p.example.com');
  });
});
