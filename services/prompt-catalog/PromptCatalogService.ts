import type { PromptManager } from '../../application/prompt/PromptManager';
import { WEIQI_ASSETS_REGISTRY_URL } from '../share/WeiqiAssetsUrls';

interface PromptResource { id: string; name: string; summary: string; path: string; type: string }
interface PromptRegistry { baseUrl?: string; resources: PromptResource[] }

/** 从 weiqi-assets 安装/更新提示词插件；插件内容只作为文本，不执行代码。 */
export class PromptCatalogService {
  constructor(
    private readonly manager: PromptManager,
    private readonly fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}

  async sync(noStore = false): Promise<{ updated: number; errors: string[] }> {
    const errors: string[] = [];
    let updated = 0;
    try {
      const registryResponse = await this.fetchImpl(WEIQI_ASSETS_REGISTRY_URL, noStore ? { cache: 'no-store' } : undefined);
      if (!registryResponse.ok) throw new Error(`registry HTTP ${registryResponse.status}`);
      const registry = await registryResponse.json() as PromptRegistry;
      if (!Array.isArray(registry.resources)) throw new Error('registry.resources 必须是数组');
      const baseUrl = new URL(registry.baseUrl || '.', WEIQI_ASSETS_REGISTRY_URL);
      const activePromptPluginIds = new Set<string>();
      for (const resource of registry.resources) {
        if (resource.type !== 'prompt') continue;
        activePromptPluginIds.add(resource.id);
        try {
          if (!resource.path || resource.path.startsWith('/') || resource.path.split('/').includes('..')) {
            throw new Error('提示词插件路径不合法');
          }
          const manifestUrl = new URL(resource.path, baseUrl);
          if (manifestUrl.origin !== baseUrl.origin) throw new Error('提示词插件必须与资源清单同源');
          const response = await this.fetchImpl(manifestUrl.toString(), noStore ? { cache: 'no-store' } : undefined);
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const manifest = await response.json() as {
            id?: string; name?: string; type?: string; version?: number;
            prompts?: Array<{ id?: string; name?: string; content?: string }>;
          };
          if (manifest.type !== 'prompt' || manifest.id !== resource.id || typeof manifest.name !== 'string'
            || !manifest.name.trim() || !Number.isInteger(manifest.version) || (manifest.version ?? 0) < 1
            || !Array.isArray(manifest.prompts) || manifest.prompts.length === 0) {
            throw new Error('提示词插件清单格式不正确');
          }
          const declared = new Set<string>();
          for (const prompt of manifest.prompts) {
            if (typeof prompt.id !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/.test(prompt.id)
              || typeof prompt.name !== 'string' || !prompt.name.trim()
              || typeof prompt.content !== 'string' || !prompt.content.trim() || declared.has(prompt.id)) {
              throw new Error(`提示词条目格式不正确或 ID 重复：${String(prompt.id)}`);
            }
            declared.add(prompt.id);
          }
          const source = `${manifest.id}@${manifest.version}`;
          for (const prompt of manifest.prompts) {
            const name = prompt.name!;
            const existing = this.manager.getEntry(prompt.id!);
            if (existing && (existing.content !== prompt.content || existing.source !== source || existing.name !== name)) {
              await this.manager.update(prompt.id!, prompt.content!, source, name);
              updated++;
            } else if (!existing) {
              await this.manager.register({ id: prompt.id!, name, content: prompt.content!, source });
              updated++;
            }
          }
          for (const entry of this.manager.list()) {
            if (entry.source.startsWith(`${manifest.id}@`) && !declared.has(entry.id)) {
              await this.manager.remove(entry.id);
              updated++;
            }
          }
        } catch (error) {
          errors.push(`${resource.id}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      // 资源仓移除了整个提示词插件时，清理它此前登记的 Prompt ID。
      for (const entry of this.manager.list()) {
        const owner = entry.source.includes('@') ? entry.source.slice(0, entry.source.lastIndexOf('@')) : '';
        if (owner && !activePromptPluginIds.has(owner)) {
          await this.manager.remove(entry.id);
          updated++;
        }
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
    return { updated, errors };
  }
}
