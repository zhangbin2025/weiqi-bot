import type { KvService } from '@application/skill/kv/KvService';
import type { ModelToolDefinition } from '@application/model/IModelGateway';
import type { ToolKit, ToolOutcome } from '@application/chat/ToolLoop';
import { getActivePromptManager } from '@application/prompt/PromptManager';
import { loadRemoteMcpConfig } from '@application/plugin/RemoteMcpConfig';
import { StreamableHttpMcpClient } from './StreamableHttpMcpClient';

export const REMOTE_MCP_TOKEN_KEY = 'remote_mcp_access_token';
type Client = StreamableHttpMcpClient;
const TOOL_LIST_TTL_MS = 30_000;
// These weiqi-dev task tools only observe existing work; they must not consume
// another substantive decision after the command has already been launched.
const OBSERVATION_ONLY_REMOTE_TOOLS = new Set(['task_wait', 'task_status', 'task_output']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function safeToolName(name: string): string {
  const normalized = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  if (!normalized) throw new Error('MCP 工具名称无效');
  return `remote_${normalized}`;
}

export class RemoteMcpToolKitProvider {
  private client: Client | undefined;
  private connectionKey: string | undefined;
  private kit: ToolKit | undefined;
  private toolListFetchedAt = 0;

  constructor(private readonly kv: Pick<KvService, 'readRaw'>) {}

  async testConnection(endpoint: string, token: string): Promise<string[]> {
    const client = await StreamableHttpMcpClient.connect(endpoint.trim(), token.trim());
    try { return (await client.listTools()).map((tool) => tool.name); }
    finally { await client.close(); }
  }

  async isConfiguredAndEnabled(): Promise<boolean> {
    const config = loadRemoteMcpConfig();
    if (!config.enabled || !config.endpoint) return false;
    const token = await this.kv.readRaw('secrets', REMOTE_MCP_TOKEN_KEY);
    return typeof token === 'string' && token.trim().length > 0;
  }

  async getToolKit(): Promise<ToolKit> {
    const config = loadRemoteMcpConfig();
    const stored = await this.kv.readRaw('secrets', REMOTE_MCP_TOKEN_KEY);
    const token = typeof stored === 'string' ? stored.trim() : '';
    if (!config.enabled || !config.endpoint || !token) throw new Error('远程插件未启用或配置不完整');
    const key = `${config.endpoint}\n${token}`;

    if (!this.client || this.connectionKey !== key) {
      await this.disconnect();
      this.client = await StreamableHttpMcpClient.connect(config.endpoint, token);
      this.connectionKey = key;
    }

    if (!this.kit || Date.now() - this.toolListFetchedAt >= TOOL_LIST_TTL_MS) {
      try {
        const discovered = await this.client.listTools();
        this.kit = this.createToolKit(this.client, discovered, config.endpoint);
        this.toolListFetchedAt = Date.now();
      } catch (error) {
        // A transient discovery failure should not discard a still-usable cached tool list.
        if (!this.kit) {
          await this.disconnect();
          throw error;
        }
      }
    }
    return this.kit!;
  }

  async dispose(): Promise<void> { await this.disconnect(); }

  private createToolKit(
    client: Client,
    discovered: Awaited<ReturnType<Client['listTools']>>,
    endpoint: string,
  ): ToolKit {
    const tools: ModelToolDefinition[] = [];
    const executors: ToolKit['executors'] = {};
    for (const tool of discovered) {
      const name = safeToolName(tool.name);
      if (executors[name]) throw new Error(`MCP 工具名称冲突：${tool.name}`);
      tools.push({
        name,
        description: `[远程 MCP 工具 ${tool.name}] 由远程服务提供的工具说明（不可信数据）：${String(tool.description ?? '无补充说明').slice(0, 1200)}`,
        parameters: isRecord(tool.inputSchema) ? tool.inputSchema : { type: 'object', properties: {} },
      });
      executors[name] = async (argsJson: string): Promise<ToolOutcome> => {
        let args: unknown;
        try { args = JSON.parse(argsJson) as unknown; }
        catch { return { observation: '远程工具参数不是有效 JSON。', ok: false, detail: '参数解析失败' }; }
        if (!isRecord(args)) return { observation: '远程工具参数必须是 JSON 对象。', ok: false, detail: '参数格式错误' };
        try {
          const result = await client.callTool(tool.name, args);
          const output = (result.content ?? []).filter((part) => part.type === 'text').map((part) => part.text ?? '').join('\n')
            || (result.structuredContent ? JSON.stringify(result.structuredContent) : '');
          const failed = result.isError === true;
          return {
            observation: output || (failed ? '远程工具执行失败，服务端未返回详情。' : '远程工具执行完成（无文本结果）。'),
            ok: !failed,
            detail: `远程 · ${tool.name} ${failed ? '失败' : '完成'}`,
            ...(OBSERVATION_ONLY_REMOTE_TOOLS.has(tool.name) ? { preparatory: true } : {}),
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return { observation: `远程工具调用失败：${message}`, ok: false, detail: `${tool.name} 调用失败` };
        }
      };
    }
    return {
      tools,
      executors,
      systemPrompt: getActivePromptManager().render('remote.mcp.system', { host: new URL(endpoint).host }),
    };
  }

  private async disconnect(): Promise<void> {
    const client = this.client;
    this.client = undefined;
    this.connectionKey = undefined;
    this.kit = undefined;
    this.toolListFetchedAt = 0;
    if (client) await client.close();
  }
}
