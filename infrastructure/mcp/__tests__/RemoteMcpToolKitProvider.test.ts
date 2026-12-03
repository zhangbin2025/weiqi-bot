import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemoteMcpToolKitProvider, REMOTE_MCP_TOKEN_KEY } from '../RemoteMcpToolKitProvider';
import { saveRemoteMcpConfig } from '@application/plugin/RemoteMcpConfig';
import type { KvService } from '@application/skill/kv/KvService';

function json(result: unknown, id = 1): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
    status: 200, headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'test-session' },
  });
}

describe('RemoteMcpToolKitProvider', () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
    clear: () => store.clear(),
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    store.clear();
  });

  it('插件禁用时拒绝装配工具', async () => {
    vi.stubGlobal('localStorage', storage);
    saveRemoteMcpConfig({ endpoint: 'https://mcp.example/mcp', enabled: false });
    const kv = { readRaw: vi.fn().mockResolvedValue('token') } as unknown as Pick<KvService, 'readRaw'>;
    const provider = new RemoteMcpToolKitProvider(kv);
    await expect(provider.getToolKit()).rejects.toThrow('未启用');
  });

  it('启用后动态发现工具并转成宿主工具，调用结果回填', async () => {
    vi.stubGlobal('localStorage', storage);
    saveRemoteMcpConfig({ endpoint: 'https://mcp.example/mcp', enabled: true });
    const kv = { readRaw: vi.fn().mockResolvedValue('token') } as unknown as Pick<KvService, 'readRaw'>;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ protocolVersion: '2025-11-25' }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(json({ tools: [{ name: 'list_files', description: 'List files', inputSchema: { type: 'object', properties: {} } }] }, 2))
      .mockResolvedValueOnce(json({ content: [{ type: 'text', text: 'file-a.txt' }] }, 3));
    vi.stubGlobal('fetch', fetchMock);

    const provider = new RemoteMcpToolKitProvider(kv);
    const kit = await provider.getToolKit();
    expect(kit.tools.map((tool) => tool.name)).toEqual(['remote_list_files']);
    expect(kit.systemPrompt).toContain('远程 MCP 服务');
    expect(kit.systemPrompt).toContain('合并到一次 grep/rg 查询');
    const result = await kit.executors['remote_list_files']!('{}');
    expect(result.ok).toBe(true);
    expect(result.observation).toBe('file-a.txt');
    expect(kv.readRaw).toHaveBeenCalledWith('secrets', REMOTE_MCP_TOKEN_KEY);
    await provider.dispose();
  });
  it('refreshes the discovered tool list periodically without reconnecting', async () => {
    vi.stubGlobal('localStorage', storage);
    saveRemoteMcpConfig({ endpoint: 'https://mcp.example/mcp', enabled: true });
    const kv = { readRaw: vi.fn().mockResolvedValue('token') } as unknown as Pick<KvService, 'readRaw'>;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ protocolVersion: '2025-11-25' }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(json({ tools: [{ name: 'old_tool', inputSchema: { type: 'object' } }] }, 2))
      .mockResolvedValueOnce(json({ tools: [{ name: 'task_wait', description: 'Wait for task changes', inputSchema: { type: 'object' } }] }, 3))
      .mockResolvedValueOnce(json({ content: [{ type: 'text', text: 'completed' }] }, 4));
    vi.stubGlobal('fetch', fetchMock);
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);

    const provider = new RemoteMcpToolKitProvider(kv);
    const initial = await provider.getToolKit();
    expect(initial.tools.map((tool) => tool.name)).toEqual(['remote_old_tool']);
    expect(await provider.getToolKit()).toBe(initial);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    now.mockReturnValue(31_001);
    const refreshed = await provider.getToolKit();
    expect(refreshed.tools.map((tool) => tool.name)).toEqual(['remote_task_wait']);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const result = await refreshed.executors['remote_task_wait']!('{}');
    expect(result.observation).toBe('completed');
    expect(result.preparatory).toBe(true);
    await provider.dispose();
  });

});
