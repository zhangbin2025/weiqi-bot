import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createGitHubToolKit, GitHubToolKitProvider, GITHUB_TOKEN_KEY,
  saveGitHubPluginConfig,
} from '../GitHubToolKitProvider';
import type { KvService } from '@application/skill/kv/KvService';

function response(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
}
afterEach(() => { vi.unstubAllGlobals(); });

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

  it('读取文件时支持行范围，并保留完整文件 SHA', async () => {
    const content = 'one\ntwo\nthree';
    const fetcher = vi.fn().mockResolvedValue(response({
      type: 'file', path: 'README.md', sha: 'blob-sha', size: content.length, encoding: 'base64', content: btoa(content),
    }));
    const kit = createGitHubToolKit('test-token', fetcher as unknown as typeof fetch);
    const result = await kit.executors['github_get']!(JSON.stringify({
      action: 'file', repository: 'owner/repo', path: 'README.md', ref: 'main', start_line: 2, end_line: 2,
    }));
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.observation)).toMatchObject({ content: 'two', sha: 'blob-sha', total_lines: 3, line_range: { start: 2, end: 2 } });
  });

  it('Contents API 不提供大文件正文时通过 Git Blob 读取', async () => {
    const content = 'const value = 42;\n';
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ type: 'file', path: 'src/large.ts', sha: 'large-blob', size: 2_000_000, encoding: 'none', content: '' }))
      .mockResolvedValueOnce(response({ encoding: 'base64', content: btoa(content) }));
    const kit = createGitHubToolKit('test-token', fetcher as unknown as typeof fetch);
    const result = await kit.executors['github_get']!(JSON.stringify({ action: 'file', repository: 'owner/repo', path: 'src/large.ts', ref: 'main' }));
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.observation)).toMatchObject({ content, sha: 'large-blob', size: 2_000_000 });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1]?.[0]).toContain('/git/blobs/large-blob');
  });

  it('单文件 patch 在插件端读取大文件、校验 SHA、应用补丁并提交', async () => {
    const original = 'const before = 1;\n';
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ object: { sha: 'parent-sha' } }))
      .mockResolvedValueOnce(response({ tree: { sha: 'base-tree' } }))
      .mockResolvedValueOnce(response({ type: 'file', path: 'src/large.ts', sha: 'blob-old', size: 1_500_000, encoding: 'none', content: '' }))
      .mockResolvedValueOnce(response({ encoding: 'base64', content: btoa(original) }))
      .mockResolvedValueOnce(response({ sha: 'blob-new' }))
      .mockResolvedValueOnce(response({ sha: 'tree-sha' }))
      .mockResolvedValueOnce(response({ sha: 'commit-sha' }))
      .mockResolvedValueOnce(response({ ref: 'refs/heads/main' }));
    const kit = createGitHubToolKit('test-token', fetcher as unknown as typeof fetch);
    const result = await kit.executors['github_write']!(JSON.stringify({
      action: 'patch', repository: 'owner/repo', path: 'src/large.ts', branch: 'main', message: 'Patch large source',
      base_sha: 'blob-old', edits: [{ old_text: 'const before = 1;', new_text: 'const before = 2;' }],
    }));
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.observation)).toMatchObject({ commit_sha: 'commit-sha', branch: 'main' });
    expect(JSON.parse(String(fetcher.mock.calls[4]?.[1]?.body))).toEqual({ content: 'const before = 2;\n', encoding: 'utf-8' });
    expect(JSON.parse(String(fetcher.mock.calls[7]?.[1]?.body))).toEqual({ sha: 'commit-sha', force: false });
  });

  it('拒绝过期 SHA，且不会创建提交', async () => {
    const original = 'same();\nsame();\n';
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ object: { sha: 'parent-sha' } }))
      .mockResolvedValueOnce(response({ tree: { sha: 'base-tree' } }))
      .mockResolvedValueOnce(response({
        type: 'file', path: 'src/file.ts', sha: 'blob-current', size: original.length, encoding: 'base64', content: btoa(original),
      }));
    const kit = createGitHubToolKit('test-token', fetcher as unknown as typeof fetch);
    const result = await kit.executors['github_write']!(JSON.stringify({
      action: 'patch', repository: 'owner/repo', path: 'src/file.ts', branch: 'main', message: 'Stale patch',
      base_sha: 'blob-old', edits: [{ old_text: 'same();', new_text: 'changed();' }],
    }));
    expect(result.ok).toBe(false);
    expect(result.observation).toContain('文件版本已变化');
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('拒绝不唯一的补丁锚点', async () => {
    const original = 'same();\nsame();\n';
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ object: { sha: 'parent-sha' } }))
      .mockResolvedValueOnce(response({ tree: { sha: 'base-tree' } }))
      .mockResolvedValueOnce(response({
        type: 'file', path: 'src/file.ts', sha: 'blob-current', size: original.length, encoding: 'base64', content: btoa(original),
      }));
    const kit = createGitHubToolKit('test-token', fetcher as unknown as typeof fetch);
    const result = await kit.executors['github_write']!(JSON.stringify({
      action: 'patch', repository: 'owner/repo', path: 'src/file.ts', branch: 'main', message: 'Ambiguous patch',
      base_sha: 'blob-current', edits: [{ old_text: 'same();', new_text: 'changed();' }],
    }));
    expect(result.ok).toBe(false);
    expect(result.observation).toContain('补丁锚点不唯一');
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('github_commit 支持服务端 patch 提交', async () => {
    const original = 'export const value = 1;\n';
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ object: { sha: 'parent-sha' } }))
      .mockResolvedValueOnce(response({ tree: { sha: 'base-tree' } }))
      .mockResolvedValueOnce(response({
        type: 'file', path: 'src/value.ts', sha: 'blob-old', size: original.length,
        encoding: 'base64', content: btoa(original),
      }))
      .mockResolvedValueOnce(response({ sha: 'blob-new' }))
      .mockResolvedValueOnce(response({ sha: 'tree-sha' }))
      .mockResolvedValueOnce(response({ sha: 'commit-sha' }))
      .mockResolvedValueOnce(response({ ref: 'refs/heads/main' }));
    const kit = createGitHubToolKit('test-token', fetcher as unknown as typeof fetch);
    const result = await kit.executors['github_commit']!(JSON.stringify({
      repository: 'owner/repo', branch: 'main', message: 'Patch source',
      changes: [{
        path: 'src/value.ts', action: 'patch', base_sha: 'blob-old',
        edits: [{ old_text: 'value = 1', new_text: 'value = 2' }],
      }],
    }));
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.observation)).toMatchObject({ commit_sha: 'commit-sha' });
    expect(JSON.parse(String(fetcher.mock.calls[3]?.[1]?.body))).toEqual({
      content: 'export const value = 2;\n', encoding: 'utf-8',
    });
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
      repository: 'owner/repo', branch: 'feature', message: 'Add files',
      changes: [{ path: 'src/new.ts', action: 'upsert', content: 'export const ok = true;' }],
    }));
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.observation).commit_sha).toBe('commit-sha');
    expect(fetcher.mock.calls[5]?.[0]).toContain('/git/refs/heads/feature');
    expect(JSON.parse(String(fetcher.mock.calls[5]?.[1]?.body))).toEqual({ sha: 'commit-sha', force: false });
  });

  it('删除普通分支前检查默认分支，并调用 Git Refs DELETE 接口', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ default_branch: 'main' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const kit = createGitHubToolKit('test-token', fetcher as unknown as typeof fetch);
    const result = await kit.executors['github_delete_branch']!(JSON.stringify({
      repository: 'owner/repo', branch: 'feature/cleanup',
    }));
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.observation)).toMatchObject({
      repository: 'owner/repo', branch: 'feature/cleanup', deleted: true,
    });
    expect(fetcher.mock.calls[1]?.[0]).toContain('/git/refs/heads/feature%2Fcleanup');
    expect(fetcher.mock.calls[1]?.[1]?.method).toBe('DELETE');
  });

  it('拒绝删除默认分支，且不发送 DELETE 请求', async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ default_branch: 'main' }));
    const kit = createGitHubToolKit('test-token', fetcher as unknown as typeof fetch);
    const result = await kit.executors['github_delete_branch']!(JSON.stringify({
      repository: 'owner/repo', branch: 'main',
    }));
    expect(result.ok).toBe(false);
    expect(result.observation).toContain('不能删除仓库默认分支');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('拒绝带 refs 前缀的分支参数', async () => {
    const fetcher = vi.fn();
    const kit = createGitHubToolKit('test-token', fetcher as unknown as typeof fetch);
    const result = await kit.executors['github_delete_branch']!(JSON.stringify({
      repository: 'owner/repo', branch: 'refs/heads/feature',
    }));
    expect(result.ok).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('连接测试只返回 GitHub 登录名', async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ login: 'test-user' }));
    const provider = new GitHubToolKitProvider(
      { readRaw: vi.fn() } as unknown as Pick<KvService, 'readRaw'>, fetcher as unknown as typeof fetch,
    );
    await expect(provider.testConnection('token')).resolves.toBe('test-user');
  });
});
