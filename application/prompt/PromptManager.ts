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
}

export interface PromptStore {
  list(): Promise<PromptEntry[]>;
  put(entry: PromptEntry): Promise<void>;
  remove(id: string): Promise<void>;
}

let activePromptManager: PromptManager | undefined;

/** 当前应用共享的提示词登记中心；装配时设置，业务模块只按 ID 读取。 */
export function setActivePromptManager(manager: PromptManager): void {
  activePromptManager = manager;
}

export function getActivePromptManager(): PromptManager {
  if (!activePromptManager) throw new Error('PromptManager 尚未初始化');
  return activePromptManager;
}

export function getPromptText(id: string): string {
  return getActivePromptManager().get(id);
}

export class PromptManager {
  private readonly entries = new Map<string, PromptEntry>();

  constructor(private readonly store: PromptStore) {}

  async initialize(defaults: readonly PromptEntry[] = []): Promise<void> {
    this.entries.clear();
    const stored = await this.store.list();
    for (const entry of stored) this.entries.set(entry.id, { ...entry });
    for (const entry of defaults) {
      if (this.entries.has(entry.id)) continue;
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
