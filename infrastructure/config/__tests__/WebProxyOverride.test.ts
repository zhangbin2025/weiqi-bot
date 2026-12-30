import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  normalizeProxyUrl,
  loadWebProxyOverride,
  saveWebProxyOverride,
  clearWebProxyOverride,
  wrapWithRemoteProxy,
  buildProxyRequestUrl,
} from '../WebProxyOverride';

function installMemoryLocalStorage(): void {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => store.clear(),
    key: () => null,
    get length() { return store.size; },
  });
}

describe('normalizeProxyUrl', () => {
  it('http/https 合法，去掉尾斜杠', () => {
    expect(normalizeProxyUrl('https://api.weiqi.lol')).toBe('https://api.weiqi.lol');
    expect(normalizeProxyUrl('  https://api.weiqi.lol/  ')).toBe('https://api.weiqi.lol');
    expect(normalizeProxyUrl('http://localhost:8080/proxy///')).toBe('http://localhost:8080/proxy');
  });

  it('保留 URL 路径/主机大小写（不能被小写化）', () => {
    expect(normalizeProxyUrl('https://API.Example.COM/V1/Proxy')).toBe('https://API.Example.COM/V1/Proxy');
  });

  it('拒绝非 http(s) 与非法地址', () => {
    expect(() => normalizeProxyUrl('ftp://x.com')).toThrow();
    expect(() => normalizeProxyUrl('api.weiqi.lol')).toThrow();
    expect(() => normalizeProxyUrl('')).toThrow();
  });

  it('拒绝 userinfo / query / fragment（避免凭据明文与拼接冲突）', () => {
    expect(() => normalizeProxyUrl('https://user:pw@x.com')).toThrow();
    expect(() => normalizeProxyUrl('https://x.com/?token=abc')).toThrow();
    expect(() => normalizeProxyUrl('https://x.com/#frag')).toThrow();
  });
});

describe('shared proxy URL store', () => {
  beforeEach(() => installMemoryLocalStorage());
  afterEach(() => vi.unstubAllGlobals());

  it('未设置时返回 null', () => {
    expect(loadWebProxyOverride()).toBeNull();
  });

  it('save 后 load 读到归一化值，clear 后回落 null', () => {
    expect(saveWebProxyOverride('https://my.proxy.dev/')).toBe('https://my.proxy.dev');
    expect(loadWebProxyOverride()).toBe('https://my.proxy.dev');
    clearWebProxyOverride();
    expect(loadWebProxyOverride()).toBeNull();
  });

  it('损坏的值当作未设置', () => {
    localStorage.setItem('weiqi.web.proxy.override', 'not-a-url');
    expect(loadWebProxyOverride()).toBeNull();
  });
});

describe('wrapWithRemoteProxy', () => {
  beforeEach(() => installMemoryLocalStorage());
  afterEach(() => vi.unstubAllGlobals());

  it('使用共享配置包装目标 URL', () => {
    saveWebProxyOverride('https://proxy.example/v1');
    const target = 'https://llm.example/v1/chat/completions';
    expect(wrapWithRemoteProxy(target)).toBe(
      `https://proxy.example/v1/?url=${encodeURIComponent(target)}`,
    );
  });

  it('本机与私网地址不进入远程代理', () => {
    saveWebProxyOverride('https://proxy.example');
    const targets = [
      'http://127.0.0.1:8765/shared/assets/data/games/index.json.gz',
      'http://localhost:8765/shared/assets/data/games/index.json.gz',
      'http://192.168.1.20:8765/shared/assets/data/games/index.json.gz',
    ];
    for (const target of targets) {
      expect(wrapWithRemoteProxy(target)).toBe(target);
      expect(buildProxyRequestUrl(target, 'http://127.0.0.1:8765/proxy')).toBe(target);
    }
  });

  it('未设置代理或目标已包装时不重复包装', () => {
    const target = 'https://llm.example/api';
    expect(wrapWithRemoteProxy(target)).toBe(target);
    saveWebProxyOverride('https://proxy.example');
    const wrapped = wrapWithRemoteProxy(target);
    expect(wrapWithRemoteProxy(wrapped)).toBe(wrapped);
  });
});


describe('buildProxyRequestUrl（三端最终请求地址）', () => {
  beforeEach(() => installMemoryLocalStorage());
  afterEach(() => vi.unstubAllGlobals());

  it('纯 Web 直接请求远程代理，且运行中读取最新配置', () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0' });
    saveWebProxyOverride('https://remote-a.example/proxy');
    const target = 'https://site.example/data';
    expect(buildProxyRequestUrl(target, 'https://fallback.example'))
      .toBe(`https://remote-a.example/proxy/?url=${encodeURIComponent(target)}`);
    saveWebProxyOverride('https://remote-b.example/proxy');
    expect(buildProxyRequestUrl(target, 'https://fallback.example'))
      .toBe(`https://remote-b.example/proxy/?url=${encodeURIComponent(target)}`);
  });

  it('Android / Windows 先包装远程代理，再交给本地代理服务', () => {
    vi.stubGlobal('navigator', { userAgent: 'WeiqiApp/1.0' });
    saveWebProxyOverride('https://remote.example/proxy');
    const target = 'https://site.example/data';
    const remote = `https://remote.example/proxy/?url=${encodeURIComponent(target)}`;
    expect(buildProxyRequestUrl(target, 'http://127.0.0.1:8765/proxy'))
      .toBe(`http://127.0.0.1:8765/proxy/?url=${encodeURIComponent(remote)}`);
  });

  it('App 未配置远程代理时仍只经过本地代理', () => {
    vi.stubGlobal('navigator', { userAgent: 'WeiqiApp/1.0' });
    const target = 'https://site.example/data';
    expect(buildProxyRequestUrl(target, 'http://localhost:8088/proxy'))
      .toBe(`http://localhost:8088/proxy/?url=${encodeURIComponent(target)}`);
  });

  it('已包装的远程 URL 不会重复包装', () => {
    vi.stubGlobal('navigator', { userAgent: 'WeiqiApp/1.0' });
    saveWebProxyOverride('https://remote.example/proxy');
    const target = 'https://site.example/data';
    const remote = `https://remote.example/proxy/?url=${encodeURIComponent(target)}`;
    expect(buildProxyRequestUrl(remote, 'http://localhost:8088/proxy'))
      .toBe(`http://localhost:8088/proxy/?url=${encodeURIComponent(remote)}`);
  });
});
