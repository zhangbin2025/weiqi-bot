import type { KvKit } from '../../../../../../application/skill/kv/KvKit';
import type { SkillPrimitive } from '../../../../../../application/skill/SkillTypes';
import type { SkillDeps } from '../../../../../../application/chat/ChatUseCase';
import type { PluginArtifactService } from '../../../../../../application/plugin/PluginArtifactService';
import type { PluginCatalogService } from '../../../../../../services/plugin-catalog/PluginCatalogService';
import { createSkillRegistry } from '../../../../../../application/skill/SkillRegistry';
import { createBasicPrimitives } from '../../../../../../application/skill/primitives/BasicPrimitives';
import {
  createAuthFetchPrimitives, createSecretSpecRegistry,
} from '../../../../../../application/skill/primitives/AuthFetchPrimitives';
import { collectSecretSpecs } from '../../../../../../application/skill/SecretSpec';
import { UserSkillStore } from '../../../../../../application/skill/dev/UserSkillStore';
import { createSkillDevKit } from '../../../../../../application/skill/dev/SkillDevTools';
import {
  createDefaultSkillCatalog, SkillPluginInstaller, type SkillCatalogService,
} from '../../../../../../services/skill-catalog/SkillCatalogService';
import { SkillCatalogSources } from '../../../../../../services/skill-catalog/SkillCatalogSources';

export interface ChatPageSkillRuntimeDeps {
  kvKit: KvKit;
  webTools: { readonly proxyUrl: string; timeoutMs: number };
  capturePrimitives: readonly SkillPrimitive[];
  pluginCatalog?: PluginCatalogService | undefined;
  pluginArtifacts?: PluginArtifactService | undefined;
  getOperatorNames(): string[];
}

export interface ChatPageSkillRuntime {
  skillCatalog: SkillCatalogService;
  skillPluginInstaller: SkillPluginInstaller;
  skillPrimitives: ReadonlyMap<string, SkillPrimitive>;
  secretSpecs: ReturnType<typeof createSecretSpecRegistry>;
  skillDeps: SkillDeps;
}

/** 装配本地技能库、技能执行原语、依赖插件安装器与 ChatUseCase 技能依赖。 */
export async function createChatPageSkillRuntime(
  deps: ChatPageSkillRuntimeDeps,
): Promise<ChatPageSkillRuntime> {
  const userSkills = new UserSkillStore();
  const skillSources = new SkillCatalogSources();
  const secretSpecs = createSecretSpecRegistry();
  await deps.kvKit.outputService.initialize();
  const skillPrimitives = createSkillRegistry([
    ...createBasicPrimitives(deps.webTools),
    ...deps.capturePrimitives,
    ...deps.kvKit.primitives,
    ...createAuthFetchPrimitives({
      kv: deps.kvKit.service,
      specs: secretSpecs,
      timeoutMs: deps.webTools.timeoutMs,
    }),
  ]);
  const skillCatalog = createDefaultSkillCatalog({
    users: userSkills,
    sources: skillSources,
    primitives: skillPrimitives,
  });

  const installerDeps: {
    catalog?: PluginCatalogService;
    artifacts?: PluginArtifactService;
  } = {};
  if (deps.pluginCatalog !== undefined) installerDeps.catalog = deps.pluginCatalog;
  if (deps.pluginArtifacts !== undefined) installerDeps.artifacts = deps.pluginArtifacts;
  const skillPluginInstaller = new SkillPluginInstaller(installerDeps);

  const skillDeps: SkillDeps = {
    loadSkills: async () => {
      const recipes = await skillCatalog.loadSkills();
      try {
        secretSpecs.replace(collectSecretSpecs(recipes));
      } catch {
        // 多条配方声明了同名但不一致的凭据：本轮不认任何规格，避免误发凭据。
        secretSpecs.replace([]);
      }
      return recipes;
    },
    primitives: skillPrimitives,
    devKit: createSkillDevKit({
      users: userSkills,
      primitives: skillPrimitives,
      operatorNames: deps.getOperatorNames,
    }),
  };

  return { skillCatalog, skillPluginInstaller, skillPrimitives, secretSpecs, skillDeps };
}
