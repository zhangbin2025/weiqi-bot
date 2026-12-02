/** Browser-compatible MCP Streamable HTTP client. Keeps MCP details inside the host. */
export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}
export interface McpToolResult {
  content?: Array<{ type: string; text?: string; [key: string]: unknown }>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

const PROTOCOL_VERSION = '2025-11-25';

export class StreamableHttpMcpClient {
  private sessionId?: string;
  private requestId = 1;
  private closed = false;
  private constructor(private readonly endpoint: string, private readonly token: string) {}

  static async connect(endpoint: string, token: string): Promise<StreamableHttpMcpClient> {
    const url = new URL(endpoint);
    const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
    if (url.username || url.password) throw new Error('请勿将凭据嵌入 MCP 服务地址');
    if (url.protocol !== 'https:' && !localHttp) throw new Error('MCP 服务地址必须使用 HTTPS（本机 localhost 除外）');
    const client = new StreamableHttpMcpClient(url.toString(), token);
    try {
      const result = await client.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'weiqi-bot', version: '0.2.0' },
      });
      const data = result as { protocolVersion?: string };
      if (!data || typeof data !== 'object' || !data.protocolVersion) throw new Error('MCP 初始化响应无效');
      await client.notify('notifications/initialized');
      return client;
    } catch (error) {
      client.closed = true;
      throw error;
    }
  }

  async listTools(): Promise<McpToolDefinition[]> {
    const result = await this.request('tools/list', {}) as { tools?: McpToolDefinition[] };
    if (!Array.isArray(result?.tools)) throw new Error('MCP tools/list 响应格式无效');
    return result.tools;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
    return await this.request('tools/call', { name, arguments: args }) as McpToolResult;
  }

  async close(): Promise<void> { this.closed = true; }

  private async notify(method: string): Promise<void> {
    await this.post({ jsonrpc: '2.0', method });
  }

  private async request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = this.requestId++;
    const payload = await this.post({ jsonrpc: '2.0', id, method, params }) as {
      result?: unknown; error?: { message?: string; code?: number };
    };
    if (payload?.error) throw new Error(`MCP ${method} 失败：${payload.error.message ?? payload.error.code ?? '未知错误'}`);
    if (!('result' in (payload ?? {}))) throw new Error(`MCP ${method} 未返回 result`);
    return payload.result;
  }

  private async post(body: Record<string, unknown>): Promise<unknown> {
    if (this.closed) throw new Error('MCP 连接已关闭');
    const response = await fetch(this.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
        'MCP-Protocol-Version': PROTOCOL_VERSION,
      },
      body: JSON.stringify(body),
    });
    const sid = response.headers.get('Mcp-Session-Id');
    if (sid) this.sessionId = sid;
    if (!response.ok) throw new Error(`MCP HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`);
    if (response.status === 202 || body['method']?.toString().startsWith('notifications/')) return {};
    const contentType = response.headers.get('Content-Type') ?? '';
    if (contentType.includes('text/event-stream')) {
      const raw = await response.text();
      const data = raw.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('\n');
      if (!data) throw new Error('MCP SSE 响应为空');
      return JSON.parse(data) as unknown;
    }
    return await response.json() as unknown;
  }
}
