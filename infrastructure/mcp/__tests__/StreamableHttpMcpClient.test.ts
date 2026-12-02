import { afterEach, describe, expect, it, vi } from 'vitest';
import { StreamableHttpMcpClient } from '../StreamableHttpMcpClient';

describe('StreamableHttpMcpClient', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('完成 MCP 初始化、通知、工具发现和调用，并保留 session id', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (body.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-11-25' } }), {
          status: 200, headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'session-1' },
        });
      }
      if (body.method === 'tools/list') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'hello', inputSchema: { type: 'object' } }] } }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 3, result: { content: [{ type: 'text', text: 'ok' }] } }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = await StreamableHttpMcpClient.connect('https://mcp.example/mcp', 'secret-token');
    const tools = await client.listTools();
    const result = await client.callTool('hello', { value: 1 });

    expect(tools[0]?.name).toBe('hello');
    expect(result.content?.[0]?.text).toBe('ok');
    expect(calls).toHaveLength(4);
    expect((calls[0]?.init?.headers as Record<string, string>).Authorization).toBe('Bearer secret-token');
    expect((calls[2]?.init?.headers as Record<string, string>)['Mcp-Session-Id']).toBe('session-1');
    await client.close();
  });


  it('解析 Streamable HTTP 服务端使用的 SSE JSON-RPC 响应', async () => {
    const sse = (payload: unknown, session = false): Response => new Response(
      `event: message\ndata: ${JSON.stringify(payload)}\n\n`,
      { status: 200, headers: { 'Content-Type': 'text/event-stream', ...(session ? { 'Mcp-Session-Id': 'sse-session' } : {}) } },
    );
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(sse({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-11-25' } }, true))
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(sse({ jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'health_check' }] } }));
    vi.stubGlobal('fetch', fetchMock);
    const client = await StreamableHttpMcpClient.connect('https://mcp.example/mcp', 'token');
    expect(await client.listTools()).toEqual([{ name: 'health_check' }]);
    expect((fetchMock.mock.calls[2]?.[1]?.headers as Record<string, string>)['Mcp-Session-Id']).toBe('sse-session');
    await client.close();
  });

  it('拒绝非 HTTPS 的公网地址', async () => {
    await expect(StreamableHttpMcpClient.connect('http://mcp.example/mcp', 'x')).rejects.toThrow();
  });
});
