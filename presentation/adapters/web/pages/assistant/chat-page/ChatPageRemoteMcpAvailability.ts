import type { RemoteMcpToolKitProvider } from '../../../../../../infrastructure/mcp/RemoteMcpToolKitProvider';
import type { KvKit } from '../../../../../../application/skill/kv/KvKit';
import { REMOTE_MCP_TOKEN_KEY } from '../../../../../../infrastructure/mcp/RemoteMcpToolKitProvider';
import { loadRemoteMcpConfig } from '../../../../../../application/plugin/RemoteMcpConfig';

export interface ChatPageRemoteMcpAvailabilityDeps {
  getProvider(): RemoteMcpToolKitProvider | undefined;
  getKv(): KvKit['service'] | undefined;
  onAvailabilityChanged(): void;
}

/** 验证远程 MCP 配置与连接状态，集中管理远程角色的可用性。 */
export class ChatPageRemoteMcpAvailability {
  private available = false;

  constructor(private readonly deps: ChatPageRemoteMcpAvailabilityDeps) {}

  get isAvailable(): boolean {
    return this.available;
  }

  /** 同步读取配置状态，UI 不必等待远程 MCP 握手完成。 */
  get isConfigured(): boolean {
    const config = loadRemoteMcpConfig();
    return config.enabled && Boolean(config.endpoint);
  }

  async refresh(updateRoleUi = true): Promise<void> {
    const previous = this.available;
    this.available = false;
    const config = loadRemoteMcpConfig();
    const provider = this.deps.getProvider();
    const kv = this.deps.getKv();
    if (config.enabled && config.endpoint && provider && kv) {
      try {
        const stored = await kv.readRaw('secrets', REMOTE_MCP_TOKEN_KEY);
        const token = typeof stored === 'string' ? stored.trim() : '';
        if (token) {
          const tools = await provider.testConnection(config.endpoint, token);
          this.available = tools.length > 0;
        }
      } catch (error) {
        console.warn('[remote-mcp] 连接验证失败：', error instanceof Error ? error.message : String(error));
      } finally {
        // 验证连接使用的是短连接；释放旧会话，实际调用时重新建立有效 MCP 会话。
        await provider.dispose().catch(() => { /* 连接验证结果优先 */ });
      }
    }
    if (updateRoleUi && previous !== this.available) this.deps.onAvailabilityChanged();
  }
}
