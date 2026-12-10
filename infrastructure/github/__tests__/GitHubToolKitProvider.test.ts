import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createGitHubToolKit, GitHubToolKitProvider, GITHUB_TOKEN_KEY,
  saveGitHubPluginConfig,
} from '../GitHubToolKitProvider';
import type { KvService } from '@application/skill/kv/KvService';

function response(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GitHubToolKitProvider', () => {
  it('默认禁用；启用但没有 Token 时也不开放工具', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    const kv = { readRaw: vi.fn().mockResolvedValue(null) } as unknown as Pick<KvService, 'readRaw'>;
    const provider = new GitHubToolKitProvider(kv);
    expect(await provider.getToolKitIfEnabled()).toBeUndefined();
    saveGitHubPluginConfig({ enabled: true });
    expect(await provider.getToolKitIfEnabled()).toBeUndefined();
    expect(kv.readRaw).toHaveBeenCalledWith('secrets', GITHUB_TOKEN_KEY);
  });

  it('直接请求 GitHub 并解码文件内容，不发送浏览器 Cookie', async () => {
    const fetcher = vi.fn().mockResolvedValue(response({
      path: 'README.md', sha: 'blob-sha', size: 5, encoding: 'base64',
      content: btoa('hello'), html_url: 'https://github.com/o/r/blob/main/README.md',
    }));
    const kit = createGitHubToolKit('test-token', fetcher as unknown as typeof fetch);
    const result = await kit.executors['github_get']!(JSON.stringify({
      action: 'file', repository: 'owner/repo', path: 'README.md', ref: 'main',
    }));
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.observation)).toMatchObject({ content: 'hello', sha: 'blob-sha' });
    expect(fetcher).toHaveBeenCalledWith(
      expect.stringContaining('https://api.github.com/repos/owner/repo/contents/README.md'),
      expect.objectContaining({
        credentials: 'omit',
        headers: expect.objectContaining({ Authorization: 'Bearer test-token' }),
      }),
    );
  });

  it('批量提交创建一个 Commit 并以非强制方式更新分支引用', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ object: { sha: 'parent-sha' } }))
      .mockResolvedValueOnce(response({ tree: { sha: 'base-tree' } }))
      .mockResolvedValueOnce(response({ sha: 'blob-sha' }))
      .mockResolvedValueOnce(response({ sha: 'tree-sha' }))
      .mockResolvedValueOnce(response({ sha: 'commit-sha' }))
      .mockResolvedValueOnce(response({ ref: 'refs/heads/feature' }));
    const kit = createGitHubToolKit('test-token', fetcher as unknown as typeof fetch);
    const result = await kit.executors['github_commit']!(JSON.stringify({
      repository: 'owner/repo',
      branch: 'feature',
      message: 'Add files',
      changes: [{ path: 'src/new.ts', action: 'upsert', content: 'export const ok = true;' }],
    }));
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.observation).commit_sha).toBe('commit-sha');
    const lastCall = fetcher.mock.calls[5]!;
    expect(lastCall[0]).toContain('/git/refs/heads/feature');
    expect(JSON.parse(String(lastCall[1]?.body))).toEqual({ sha: 'commit-sha', force: false });
  });

  it('连接测试只返回 GitHub 登录名', async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ login: 'test-user' }));
    const provider = new GitHubToolKitProvider(
      { readRaw: vi.fn() } as unknown as Pick<KvService, 'readRaw'>,
      fetcher as unknown as typeof fetch,
    );
    await expect(provider.testConnection('token')).resolves.toBe('test-user');
  });
});
