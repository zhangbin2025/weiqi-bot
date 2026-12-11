import type { OperatorSpec, StepResult } from '../../../../../../domain/plugin/types';
import type { IPluginRuntime } from '../../../../../../domain/plugin/types';
import type { SkillPrimitive } from '../../../../../../application/skill/SkillTypes';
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
  artifacts?: { listActive(): Promise<import('../../../../../../domain/plugin/types').PluginArtifact[]> } | undefined;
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
  const registryDeps = {
    primitives: deps.primitives,
    hostOperators: deps.hostOperators,
    ...(deps.artifacts ? { artifacts: deps.artifacts } : {}),
    ...(deps.runtime ? { runtime: deps.runtime } : {}),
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
