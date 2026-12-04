import { PROMPT_POINT_ID, type IPluginRuntime } from '../../domain/plugin/types';
import type { PluginArtifactService } from '../plugin/PluginArtifactService';
import type { PromptManager } from './PromptManager';
import { isToolPromptBundleId, validateToolPromptBundle, type ToolPromptBundle } from './ToolPromptContract';

export interface PromptPluginApplyResult {
  applied: number;
  errors: string[];
}

/** 按插件更新时间顺序执行已启用提示词插件；后执行的覆盖先执行的。 */
export async function applyEnabledPromptPlugins(
  manager: PromptManager,
  artifacts: Pick<PluginArtifactService, 'list'>,
  runtime: IPluginRuntime,
): Promise<PromptPluginApplyResult> {
  const errors: string[] = [];
  let applied = 0;
  const plugins = (await artifacts.list())
    .filter((artifact) => artifact.enabled && artifact.pointId === PROMPT_POINT_ID)
    .sort((a, b) => a.updatedAt - b.updatedAt || a.createdAt - b.createdAt || a.id.localeCompare(b.id));

  for (const artifact of plugins) {
    try {
      const result = await runtime.run(artifact.code, {}, artifact.spec);
      if (!result.ok) {
        errors.push(`${artifact.name}: ${result.phase}${result.error?.message ? ` - ${result.error.message}` : ''}`);
        continue;
      }
      const output = result.output;
      if (!output || typeof output !== 'object' || Array.isArray(output) || Object.keys(output).length === 0) {
        errors.push(`${artifact.name}: 返回值不是有效的提示词映射对象`);
        continue;
      }
      const values = output as Record<string, unknown>;
      const textOverrides: Record<string, string> = {};
      const toolOverrides: Record<string, ToolPromptBundle> = {};
      const invalid: string[] = [];
      for (const [id, value] of Object.entries(values)) {
        if (!manager.getEntry(id)) {
          invalid.push(`未知 Prompt/工具接口：${id}`);
        } else if (isToolPromptBundleId(id)) {
          const issues = validateToolPromptBundle(id, value);
          if (issues.length) invalid.push(...issues);
          else toolOverrides[id] = value as ToolPromptBundle;
        } else if (typeof value === 'string' && value.trim()) {
          textOverrides[id] = value;
        } else {
          invalid.push(`${id} 必须提供非空正文`);
        }
      }
      // 一个插件的输出先整体校验，再统一应用，避免错误包导致半套提示词生效。
      if (invalid.length) {
        errors.push(`${artifact.name}: ${invalid.join('；')}`);
        continue;
      }
      const source = `用户插件：${artifact.name} (${artifact.id})`;
      const textCount = Object.keys(textOverrides).length
        ? await manager.applyOverrides(textOverrides, source) : 0;
      const toolCount = Object.keys(toolOverrides).length
        ? await manager.applyToolPromptOverrides(toolOverrides, source) : 0;
      const count = textCount + toolCount;
      if (count === 0) errors.push(`${artifact.name}: 没有覆盖任何宿主提示词接口`);
      applied += count;
    } catch (error) {
      errors.push(`${artifact.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { applied, errors };
}

