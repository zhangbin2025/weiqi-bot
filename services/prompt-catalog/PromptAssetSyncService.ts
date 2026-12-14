import type { PromptManager } from './PromptManager';
import { PluginCatalogClient } from '../../services/plugin-catalog/PluginCatalogClient';
import { PluginCatalogSources } from '../../services/plugin-catalog/PluginCatalogSources';

export interface PromptAssetSyncResult {
  applied: number;
  errors: string[];
}

/** 从共享资源源同步纯 JSON 提示词；不执行远端代码，也不新增宿主未声明的 Prompt ID。 */
export class PromptAssetSyncService {
  constructor(
    private readonly client = new PluginCatalogClient(),
    private readonly sources = new PluginCatalogSources(),
  ) {}

  async sync(manager: PromptManager, noStore = false): Promise<PromptAssetSyncResult> {
    let applied = 0;
    const errors: string[] = [];
    for (const source of await this.sources.list()) {
      let registry: Awaited<ReturnType<PluginCatalogClient['fetchRegistry']>>;
      try {
        registry = await this.client.fetchRegistry(source.url, noStore);
      } catch (error) {
        errors.push(`${source.url}: ${messageOf(error)}`);
        continue;
      }
      const resources = registry.resources.filter((item) => item.resource.type === 'prompt');
      for (const resource of resources) {
        try {
          const bundle = await this.client.fetchPromptBundle(resource, noStore);
          const overrides: Record<string, string> = {};
          const unknown: string[] = [];
          for (const prompt of bundle.prompts) {
            if (!manager.getEntry(prompt.id)) unknown.push(prompt.id);
            else overrides[prompt.id] = prompt.content;
          }
          if (unknown.length) {
            errors.push(`${bundle.name}: 未登记的 Prompt ID：${unknown.join('、')}`);
            continue;
          }
          const count = await manager.applyOverrides(
            overrides,
            `weiqi-assets：${bundle.name} v${bundle.version}`,
          );
          applied += count;
          if (count === 0) errors.push(`${bundle.name}: 没有覆盖任何宿主 Prompt ID`);
        } catch (error) {
          errors.push(`${resource.resource.id ?? resource.manifestUrl}: ${messageOf(error)}`);
        }
      }
    }
    return { applied, errors };
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
