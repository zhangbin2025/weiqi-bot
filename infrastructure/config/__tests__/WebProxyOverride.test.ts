import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  isWebProxyOverrideEnabled,
  setWebProxyOverrideEnabled,
  loadActiveWebProxyOverride,
  loadWebProxyOverride,
  saveWebProxyOverride,
  wrapWithRemoteProxy,
  buildProxyRequestUrl,
} from '../WebProxyOverride';

describe('WebProxyOverride on/off', () => {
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

  it('off 保留地址但生效值为 null，on 恢复', () => {
    saveWebProxyOverride('https://proxy.example.com');
    expect(loadActiveWebProxyOverride()).toBe('https://proxy.example.com');

    setWebProxyOverrideEnabled(false);
    expect(isWebProxyOverrideEnabled()).toBe(false);
    expect(loadWebProxyOverride()).toBe('https://proxy.example.com');
    expect(loadActiveWebProxyOverride()).toBeNull();

    setWebProxyOverrideEnabled(true);
    expect(loadActiveWebProxyOverride()).toBe('https://proxy.example.com');
  });

  it('停用时请求不再包装远程代理，启用后恢复', () => {
    saveWebProxyOverride('https://proxy.example.com');
    const target = 'https://example.com/data';
    expect(wrapWithRemoteProxy(target)).toBe(
      'https://proxy.example.com/?url=' + encodeURIComponent(target),
    );

    setWebProxyOverrideEnabled(false);
    expect(wrapWithRemoteProxy(target)).toBe(target);
    expect(buildProxyRequestUrl(target, 'https://api.weiqi.lol')).toBe(
      'https://api.weiqi.lol/?url=' + encodeURIComponent(target),
    );

    setWebProxyOverrideEnabled(true);
    expect(wrapWithRemoteProxy(target)).toBe(
      'https://proxy.example.com/?url=' + encodeURIComponent(target),
    );
    expect(buildProxyRequestUrl(target, 'https://api.weiqi.lol')).toBe(
      'https://proxy.example.com/?url=' + encodeURIComponent(target),
    );
  });
});
