/**
 * 通用带凭据直连原语：模型无法把 token 发到白名单外，也永远看不到明文。
 */
import { describe, it, expect, vi } from 'vitest';
import {
  createAuthFetchPrimitives, createSecretSpecRegistry, validateAuthUrl, buildAuthRequest,
  HTTP_FETCH_AUTH_TOOL_NAME, SECRET_PROMPT_TOOL_NAME, SECRET_PROMPT_SCHEME,
} from '../AuthFetchPrimitives';
import { createMemoryWebFetchCache } from '../../../../application/chat/WebFetchCache';
import type { SecretSpec } from '../../../SecretSpec';
import { CONTEXT_LIMITS } from '@application/chat/ConversationPrompt';

const API_SPEC: SecretSpec = {
  key: 'service_token',
  label: 'Service Token',
  setupUrl: 'https://example.com/tokens',
  allowedHosts: ['api.example.com'],
  header: { name: 'Authorization', prefix: 'Bearer ' },
};

function jsonResponse(status: number, body: string, headers: Record<string, string> = {}): Response {
  return {
    status, statusText: status === 200 ? 'OK' : 'ERR', ok: status >= 200 && status < 300,
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
    text: async () => body,
  } as unknown as Response;
}

function setup(opts: {
  token?: unknown;
  response?: Response;
  specs?: SecretSpec[];
  onReadRaw?: () => void;
} = {}) {
  const cache = createMemoryWebFetchCache();
  const fetchImpl = vi.fn(async () => opts.response ?? jsonResponse(200, '{"ok":true}'));
  const kv = {
    readRaw: vi.fn(async (_domain: string, _key: string) => {
      opts.onReadRaw?.();
      return opts.token ?? null;
    }),
  };
  const specs = createSecretSpecRegistry(opts.specs ?? [API_SPEC]);
  const prims = createAuthFetchPrimitives({
    kv: kv as never, specs, cache, fetchImpl: fetchImpl as never, timeoutMs: 1000,
  });
  const auth = prims.find((p) => p.name === HTTP_FETCH_AUTH_TOOL_NAME)!;
  const prompt = prims.find((p) => p.name === SECRET_PROMPT_TOOL_NAME)!;
  return { auth, prompt, fetchImpl, kv, cache, specs };
}

const call = (url: string, secretKey = 'service_token') => ({ url, secretKey });

/** POST 配方：只把 query 里的 query 键搬进 body，其余参数写成固定值 */
const TAVILY: SecretSpec = {
  key: 'tavily_api_key',
  label: 'Tavily API Key',
  allowedHosts: ['api.tavily.com'],
  header: { name: 'Authorization', prefix: 'Bearer ' },
  method: 'POST',
  bodyStatic: { search_depth: 'basic', max_results: 5, include_answer: true, include_raw_content: false },
  bodyQueryParams: ['query'],
};

describe('validateAuthUrl（host 白名单由配方声明，模型无法扩张）', () => {
  it('只收 https、host 精确匹配、禁 userinfo / 端口 / 片段', () => {
    expect(validateAuthUrl('https://api.example.com/user?per_page=30', API_SPEC))
      .toBe('https://api.example.com/user?per_page=30');
    expect(validateAuthUrl('https://API.EXAMPLE.COM/user', API_SPEC))
      .toBe('https://api.example.com/user');
  });
  it('拒绝白名单外的 host（含相似域名 / 子域 / 协议降级 / 带端口）', () => {
    for (const u of [
      'https://evil.com/user',
      'https://api.example.com.evil.com/user',
      'https://sub.api.example.com/user',
      'http://api.example.com/user',
      'https://api.example.com:8443/user',
      'https://user:pw@api.example.com/user',
      'https://api.example.com/user#frag',
    ]) expect(() => validateAuthUrl(u, API_SPEC)).toThrow();
  });
});

describe('buildAuthRequest（POST body 由配方强制，模型只能给 query）', () => {
  it('GET 配方：URL 原样，不产生 body', () => {
    const r = buildAuthRequest('https://api.example.com/user?per_page=30', API_SPEC);
    expect(r).toEqual({ requestUrl: 'https://api.example.com/user?per_page=30', method: 'GET' });
  });

  it('POST 配方：query 白名单键进 body，静态字段补齐，多余参数丢弃', () => {
    const r = buildAuthRequest(
      'https://api.tavily.com/search?query=%E6%9C%80%E6%96%B0%20AI%20Agent&max_results=99&evil=1',
      TAVILY,
    );
    expect(r.method).toBe('POST');
    // 只保留白名单内的 query 参数，模型夹带的 max_results=99 / evil=1 不发对端
    expect(r.requestUrl).toBe('https://api.tavily.com/search?query=%E6%9C%80%E6%96%B0+AI+Agent');
    expect(JSON.parse(r.body!)).toEqual({
      query: '最新 AI Agent',
      search_depth: 'basic', max_results: 5,
      include_answer: true, include_raw_content: false,
    });
  });

  it('POST 配方白名单外的 host 在建请求时就被拒，body 不会生成', () => {
    expect(() => buildAuthRequest('https://evil.com/search?query=x', TAVILY)).toThrow(/允许发往/);
  });

  it('静态字段后写：模型无法用同名 query 覆盖配方固定值', () => {
    const spec: SecretSpec = { ...TAVILY, bodyQueryParams: ['query', 'max_results'] };
    const r = buildAuthRequest('https://api.tavily.com/search?query=x&max_results=99', spec);
    expect(JSON.parse(r.body!).max_results).toBe(5);
  });
});

describe('http_fetch_auth', () => {
  it('两个工具名固定，参数只有 url / secretKey（没有 header / hosts 参数）', async () => {
    const { auth, prompt } = setup();
    expect(Object.keys(auth.definition.parameters.properties as object)).toEqual(['url', 'secretKey']);
    expect(auth.definition.parameters.additionalProperties).toBe(false);
    expect(prompt.definition.parameters.properties).toHaveProperty('secretKey');
  });

  it('规格表里没有的 key：不发请求、不读凭据，明确拒绝', async () => {
    const { auth, fetchImpl, kv } = setup();
    const r = await auth.execute(call('https://api.example.com/user', 'not_declared'));
    expect(r.ok).toBe(false);
    expect(r.observation).toContain('未知凭据');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(kv.readRaw).not.toHaveBeenCalled();
  });

  it('白名单外 URL：在读凭据之前就拒绝，绝不把 token 发出去', async () => {
    const { auth, fetchImpl, kv } = setup({ token: 'ghp_SECRET_TOKEN_1234' });
    const r = await auth.execute(call('https://evil.com/steal'));
    expect(r.ok).toBe(false);
    expect(r.observation).toContain('参数无效');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(kv.readRaw).not.toHaveBeenCalled();
  });

  it('凭据未配置：回 secret-prompt 链接，观察里没有任何明文', async () => {
    const { auth, fetchImpl } = setup({ token: null });
    const r = await auth.execute(call('https://api.example.com/user'));
    expect(r.ok).toBe(false);
    expect(r.observation).toContain(`${SECRET_PROMPT_SCHEME}service_token`);
    expect(r.observation).toContain('只把下面这条链接原样贴给用户');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('401 = 重认证：回同一条配置链接，不发第二次请求', async () => {
    const { auth, fetchImpl } = setup({
      token: 'ghp_EXPIRED_TOKEN_1234', response: jsonResponse(401, '{"message":"Bad credentials"}'),
    });
    const r = await auth.execute(call('https://api.example.com/user'));
    expect(r.ok).toBe(false);
    expect(r.observation).toContain('401');
    expect(r.observation).toContain(`${SECRET_PROMPT_SCHEME}service_token`);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('403 限流不是失效：如实回状态，不误叫用户重配', async () => {
    const { auth } = setup({ token: 'ghp_VALID_TOKEN_1234', response: jsonResponse(403, 'rate limited') });
    const r = await auth.execute(call('https://api.example.com/user'));
    expect(r.ok).toBe(false);
    expect(r.observation).toContain('HTTP 403');
    expect(r.observation).not.toContain(SECRET_PROMPT_SCHEME);
  });

  it('成功：header 由配方声明拼出、credentials omit、观察/缓存/URL 都不含 token', async () => {
    const token = 'ghp_VALID_TOKEN_1234';
    const { auth, fetchImpl, cache } = setup({ token, response: jsonResponse(200, '{"login":"me"}') });
    const r = await auth.execute(call('https://api.example.com/user'));
    expect(r.ok).toBe(true);
    expect(r.preparatory).toBe(true);
    const init = fetchImpl.mock.calls[0]![1] as RequestInit;
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('omit');
    expect(init.cache).toBe('no-store');
    expect((init.headers as Record<string, string>)['Authorization']).toBe(`Bearer ${token}`);
    // 明文只出现在 header 值里；观察、缓存、URL、detail 一律不含
    expect(r.observation).not.toContain(token);
    expect(r.detail).not.toContain(token);
    const cached = cache.get('https://api.example.com/user');
    expect(cached?.text).toBe('{"login":"me"}');
    expect(JSON.stringify(cached)).not.toContain(token);
  });

  it('长正文按 maxCharsPerMessage 收口并指路 web_cache_read，完整正文仍在缓存', async () => {
    const long = 'x'.repeat(9000);
    const { auth, cache } = setup({ token: 'ghp_VALID_TOKEN_1234', response: jsonResponse(200, long) });
    const r = await auth.execute(call('https://api.example.com/big'));
    expect(r.observation.length).toBeLessThanOrEqual(CONTEXT_LIMITS.maxCharsPerMessage);
    expect(r.observation).toContain('web_cache_read');
    expect(r.observation).toContain('[预览 ');
    expect(r.observation).toContain('未到末尾');
    expect(cache.get('https://api.example.com/big')?.text).toBe(long);
  });

  it('规格表的 replace 生效：刷新成别的 host 后，旧的 API URL 立刻被拒', async () => {
    const { auth, specs, fetchImpl } = setup({ token: 'ghp_VALID_TOKEN_1234' });
    specs.replace([{ ...API_SPEC, allowedHosts: ['search.example.net'], header: { name: 'X-Key', prefix: 'Token ' } }]);
    const r = await auth.execute(call('https://api.example.com/user'));
    expect(r.ok).toBe(false);
    expect(r.observation).toContain('参数无效');
    expect(fetchImpl).not.toHaveBeenCalled();
    // 新 host 用新的 header 拼法
    const r2 = await auth.execute(call('https://search.example.net/me'));
    expect(r2.ok).toBe(true);
    const init = fetchImpl.mock.calls[0]![1] as RequestInit;
    expect((init.headers as Record<string, string>)['X-Key']).toBe('Token ghp_VALID_TOKEN_1234');
    expect(init.headers).not.toHaveProperty('Authorization');
  });

  it('POST 配方：按 spec 发 POST，header 由宿主拼，body 不含明文、观察/缓存/detail 也不含', async () => {
    const token = 'tvly_SECRET_KEY_1234';
    const { auth, fetchImpl, cache } = setup({
      specs: [TAVILY], token,
      response: jsonResponse(200, '{"query":"x","results":[]}'),
    });
    const r = await auth.execute(call(
      'https://api.tavily.com/search?query=weiqi&evil=1', 'tavily_api_key',
    ));
    expect(r.ok).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe('https://api.tavily.com/search?query=weiqi');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect((init.headers as Record<string, string>)['Authorization']).toBe(`Bearer ${token}`);
    expect(init.credentials).toBe('omit');
    expect(JSON.parse(init.body as string)).toEqual({
      query: 'weiqi',
      search_depth: 'basic', max_results: 5,
      include_answer: true, include_raw_content: false,
    });
    // 明文只活在 header 值里；body / URL / 观察 / 缓存 / detail 一律不含
    expect(init.body as string).not.toContain(token);
    expect(url).not.toContain(token);
    expect(r.observation).not.toContain(token);
    expect(r.detail).not.toContain(token);
    expect(JSON.stringify(cache.get('https://api.tavily.com/search?query=weiqi'))).not.toContain(token);
  });

  it('POST 配方仍只收 url + secretKey 两个参数（工具签名不变）', () => {
    const { auth } = setup({ specs: [TAVILY] });
    expect(Object.keys(auth.definition.parameters.properties as object)).toEqual(['url', 'secretKey']);
    expect(auth.definition.parameters.additionalProperties).toBe(false);
  });

  it('缓存续读提示使用当前支持的 match 模式', async () => {
    const s = setup({ token: 'ghp_VALID_TOKEN_1234' });
    const result = await s.auth.execute(call('https://api.example.com/user'));
    expect(result.observation).toContain('mode=slice 分页 / mode=match 正则提取');
    expect(result.observation).not.toContain('mode=grep');
  });

  it('readRaw 抛错 / fetch 抛错都如实回执，不编造正文', async () => {
    const bare = createAuthFetchPrimitives({
      kv: { readRaw: async () => { throw new Error('storage down'); } } as never,
      specs: createSecretSpecRegistry([API_SPEC]), cache: createMemoryWebFetchCache(),
      fetchImpl: (async () => jsonResponse(200, '{}')) as never, timeoutMs: 1000,
    });
    const a = bare.find((p) => p.name === HTTP_FETCH_AUTH_TOOL_NAME)!;
    expect((await a.execute(call('https://api.example.com/user'))).observation).toContain('读取本地凭据失败');

    const b = setup({ token: 'ghp_VALID_TOKEN_1234' });
    b.fetchImpl.mockRejectedValueOnce(new Error('CORS blocked'));
    expect((await b.auth.execute(call('https://api.example.com/user'))).observation)
      .toContain('CORS blocked');
  });
});

describe('secret_prompt（修改也弹框）', () => {
  it('无论是否已配置都回同一条链接（本原语不读存储）', async () => {
    const { prompt, kv } = setup({ token: 'ghp_ANY_TOKEN_1234' });
    const r = await prompt.execute({ secretKey: 'service_token' });
    expect(r.ok).toBe(true);
    expect(r.observation).toContain(`${SECRET_PROMPT_SCHEME}service_token`);
    expect(r.observation).toContain('已有值会被覆盖');
    expect(kv.readRaw).not.toHaveBeenCalled();
  });

  it('规格表里没有的 key 拒绝弹框，防止模型编 key 骗输入框', async () => {
    const { prompt } = setup();
    const r = await prompt.execute({ secretKey: 'made_up' });
    expect(r.ok).toBe(false);
    expect(r.observation).not.toContain(SECRET_PROMPT_SCHEME);
  });
});
