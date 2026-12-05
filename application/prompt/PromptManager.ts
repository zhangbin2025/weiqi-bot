import promptBootstrap from './bootstrap-prompts.json';
import { validateToolPromptBundle } from './ToolPromptContract';
import type { ToolPromptBundle } from './ToolPromptContract';

/**
 * LLM 非用户消息的统一登记中心。
 * 固定提示词/工具说明只通过 PromptManager 读取；动态业务数据由调用方作为变量传入。
 */
export interface PromptEntry {
  id: string;
  name: string;
  content: string;
  source: string;
  version: number;
  updatedAt: number;
  module?: string;
  level?: 'core' | 'entry' | 'help' | 'tool';
  loadPolicy?: 'always' | 'on_demand' | 'contextual';
}

export interface PromptStore {
  list(): Promise<PromptEntry[]>;
  put(entry: PromptEntry): Promise<void>;
  remove(id: string): Promise<void>;
}

let activePromptManager: PromptManager | undefined;

/** 当前应用共享的提示词登记中心；装配时设置，业务模块只按 ID 读取。 */
export function setActivePromptManager(manager: PromptManager | undefined): void {
  activePromptManager = manager;
}

export function getActivePromptManager(): PromptManager {
  if (!activePromptManager) throw new Error('PromptManager 尚未初始化');
  return activePromptManager;
}

const builtinPromptEntries: PromptEntry[] = promptBootstrap.prompts.map((entry) => ({
  ...entry, source: `宿主内置 v${promptBootstrap.version}`, version: 1, updatedAt: 0,
} as PromptEntry));

/** 没有活动会话 PromptManager 的页面仍可读取宿主内置提示词。 */
export function getPromptText(id: string): string {
  try {
    if (activePromptManager) return activePromptManager.get(id);
  } catch {
    // 活动管理器尚未加载该 ID 时，回退到宿主内置快照。
  }
  const builtin = builtinPromptEntries.find((entry) => entry.id === id);
  if (!builtin) throw new Error(`未注册的 Prompt ID：${id}`);
  return builtin.content;
}

export function getPromptEntries(): PromptEntry[] {
  const active = activePromptManager?.list() ?? [];
  return active.length > 0 ? active : builtinPromptEntries.map((entry) => ({ ...entry }));
}

export function renderPromptText(id: string, values: Record<string, string | number>): string {
  let content = getPromptText(id);
  for (const [key, value] of Object.entries(values)) {
    content = content.replaceAll(`{{${key}}}`, String(value));
  }
  return content;
}

export class PromptManager {
  private readonly entries = new Map<string, PromptEntry>();

  constructor(private readonly store: PromptStore) {}

  async initialize(defaults: readonly PromptEntry[] = []): Promise<void> {
    this.entries.clear();
    const stored = await this.store.list();
    if (defaults.length === 0) {
      // 未传宿主快照时保留通用管理器的持久化恢复能力（如单元测试或独立调用方）。
      for (const entry of stored) this.entries.set(entry.id, { ...entry });
      return;
    }
    // 宿主内置提示词以随宿主发布的快照为准；只清理旧版 assets 内置插件留下的记录，
    // 其他通过 PromptManager.register() 注册的条目继续持久化。用户插件覆盖会在装配后重新应用。
    for (const entry of stored) {
      if (entry.source === 'prompt.core' || entry.source.startsWith('prompt.core@')) {
        await this.store.remove(entry.id);
      } else {
        this.entries.set(entry.id, { ...entry });
      }
    }
    for (const entry of defaults) {
      this.entries.set(entry.id, { ...entry });
      await this.store.put(entry);
    }
  }

  async register(input: Omit<PromptEntry, 'version' | 'updatedAt'>): Promise<PromptEntry> {
    if (this.entries.has(input.id)) throw new Error(`Prompt ID 已存在：${input.id}`);
    return this.save({ ...input, version: 1, updatedAt: Date.now() });
  }

  async update(id: string, content: string, source?: string, name?: string): Promise<PromptEntry> {
    const current = this.require(id);
    return this.save({
      ...current,
      content,
      name: name ?? current.name,
      source: source ?? current.source,
      version: current.version + 1,
      updatedAt: Date.now(),
    });
  }

  /** 整体覆盖一个或多个工具提示词包；每个包必须完整符合宿主接口。 */
  async applyToolPromptOverrides(
    overrides: Readonly<Record<string, ToolPromptBundle>>,
    source: string,
  ): Promise<number> {
    const entries = Object.entries(overrides);
    const errors = entries.flatMap(([id, bundle]) => validateToolPromptBundle(id, bundle));
    if (errors.length) throw new Error(errors.join('；'));
    for (const [id, bundle] of entries) {
      if (!this.entries.has(id)) throw new Error(`宿主未注册工具提示词接口：${id}`);
    }
    for (const [id, bundle] of entries) {
      await this.update(id, JSON.stringify(bundle, null, 2), source);
    }
    return entries.length;
  }

  /** 按顺序覆盖已存在的宿主 Prompt ID；后调用者自然覆盖先调用者。 */
  async applyOverrides(
    overrides: Readonly<Record<string, string>>,
    source: string,
  ): Promise<number> {
    let applied = 0;
    for (const [id, content] of Object.entries(overrides)) {
      if (!this.entries.has(id)) continue; // 插件只能覆盖宿主已声明的 ID
      await this.update(id, content, source);
      applied++;
    }
    return applied;
  }

  async remove(id: string): Promise<void> {
    if (!this.entries.has(id)) return;
    await this.store.remove(id);
    this.entries.delete(id);
  }

  get(id: string): string {
    return this.require(id).content;
  }

  render(id: string, variables: Readonly<Record<string, string | number>>): string {
    return this.get(id).replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (token, key: string) =>
      Object.prototype.hasOwnProperty.call(variables, key) ? String(variables[key]) : token,
    );
  }

  getEntry(id: string): PromptEntry | undefined {
    const entry = this.entries.get(id);
    return entry ? { ...entry } : undefined;
  }

  list(): PromptEntry[] {
    return [...this.entries.values()].map((entry) => ({ ...entry })).sort((a, b) => a.id.localeCompare(b.id));
  }

  private require(id: string): PromptEntry {
    const entry = this.entries.get(id);
    if (!entry) throw new Error(`未注册的 Prompt ID：${id}`);
    return entry;
  }

  private async save(entry: PromptEntry): Promise<PromptEntry> {
    if (!entry.id.trim() || !entry.content.trim()) throw new Error('Prompt ID 和内容不能为空');
    await this.store.put(entry);
    this.entries.set(entry.id, { ...entry });
    return { ...entry };
  }
}
