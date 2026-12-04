import { PROMPT_POINT_ID, type IPluginRuntime } from '../../domain/plugin/types';
import type { PluginArtifactService } from '../plugin/PluginArtifactService';
import type { PromptManager } from './PromptManager';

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
      if (!output || typeof output !== 'object' || Array.isArray(output)
        || Object.entries(output as Record<string, unknown>).some(([, value]) => typeof value !== 'string' || !value.trim())) {
        errors.push(`${artifact.name}: 返回值不是有效的提示词映射对象`);
        continue;
      }
      const count = await manager.applyOverrides(
        output as Record<string, string>,
        `用户插件：${artifact.name} (${artifact.id})`,
      );
      if (count === 0) errors.push(`${artifact.name}: 没有覆盖任何宿主内置 Prompt ID`);
      applied += count;
    } catch (error) {
      errors.push(`${artifact.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { applied, errors };
}

