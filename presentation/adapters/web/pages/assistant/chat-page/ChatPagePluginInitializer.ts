import { createPluginSystem, type PluginSystem } from '../../../../../../application/plugin/PluginSystem';
import { PluginCatalogService } from '../../../../../../services/plugin-catalog/PluginCatalogService';

export interface ChatPagePluginResult {
  plugin: PluginSystem | undefined;
  catalog: PluginCatalogService | undefined;
}

/** 初始化可选插件系统与在线目录；装配失败时按设计降级为纯聊天。 */
export async function initializeChatPagePlugins(
  onArtifactChange: () => Promise<void>,
): Promise<ChatPagePluginResult> {
  try {
    const plugin = await createPluginSystem({ onArtifactChange });
    const catalog = new PluginCatalogService({
      artifacts: plugin.artifacts,
      runtime: plugin.runtime,
      behaviors: plugin.behaviors,
    });
    return { plugin, catalog };
  } catch {
    return { plugin: undefined, catalog: undefined };
  }
}
