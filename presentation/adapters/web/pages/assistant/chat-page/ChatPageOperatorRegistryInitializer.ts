import type {
  IPluginRuntime, OperatorSpec, PluginArtifact, StepResult,
} from '../../../../../../domain/plugin/types';
import type { SkillPrimitive } from '../../../../../../application/skill/SkillTypes';
import type { PluginArtifactService } from '../../../../../../application/plugin/PluginArtifactService';
import {
  createOperatorRegistry,
  type OperatorRegistry,
} from '../../../../../../application/plugin/OperatorRegistry';

export interface OperatorRegistryHolder {
  item: OperatorRegistry | undefined;
}

export interface ChatPageOperatorRegistryDeps {
  holder: OperatorRegistryHolder;
  primitives: readonly SkillPrimitive[];
  hostOperators: readonly OperatorSpec[];
  artifacts?: PluginArtifactService | undefined;
  runtime?: IPluginRuntime | undefined;
}

export interface ChatPageOperatorRegistryResult {
  registry: OperatorRegistry;
  refresh(): Promise<void>;
}

/** 装配宿主算子表，并提供稳定代理，避免刷新时替换 ChatUseCase 持有的引用。 */
export async function initializeChatPageOperatorRegistry(
  deps: ChatPageOperatorRegistryDeps,
): Promise<ChatPageOperatorRegistryResult> {
  const artifacts = deps.artifacts ?? {
    listActive: async () => [] as PluginArtifact[],
  } as unknown as PluginArtifactService;
  const runtime = deps.runtime ?? {
    run: (_code: string, _input: unknown, _spec: unknown): Promise<never> =>
      Promise.reject(new Error('插件系统未装配，无法执行插件算子')),
    dispose: async () => { /* 无运行时可释放 */ },
  } as unknown as IPluginRuntime;

  const registryDeps = {
    primitives: deps.primitives,
    hostOperators: deps.hostOperators,
    artifacts,
    runtime,
  };
  const rebuild = async (): Promise<OperatorRegistry> => createOperatorRegistry(registryDeps);
  try {
    deps.holder.item = await rebuild();
  } catch {
    deps.holder.item = undefined;
  }

  const holder = deps.holder;
  const registry: OperatorRegistry = {
    get specs(): ReadonlyMap<string, OperatorSpec> {
      return holder.item?.specs ?? new Map();
    },
    get: (name: string) => holder.item?.get(name),
    run: (name: string, args: Record<string, unknown>): Promise<StepResult> =>
      holder.item
        ? holder.item.run(name, args)
        : Promise.reject(new Error('算子表未装配')),
  };
  const refresh = async (): Promise<void> => {
    try {
      holder.item = await rebuild();
    } catch {
      // 刷新失败保留旧表，不打断对话。
    }
  };
  return { registry, refresh };
}
