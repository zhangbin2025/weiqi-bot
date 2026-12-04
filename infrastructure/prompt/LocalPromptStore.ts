import { LocalStorageAdapter } from '../storage/adapters/web/LocalStorageAdapter';
import type { PromptEntry, PromptStore } from '../../application/prompt/PromptManager';

const STORAGE_KEY = 'llm-prompts';

/** PromptManager 的本地持久化；不依赖会话，刷新/新会话后仍然有效。 */
export class LocalPromptStore implements PromptStore {
  constructor(private readonly storage = new LocalStorageAdapter('weiqi-bot')) {}

  async list(): Promise<PromptEntry[]> {
    await this.storage.initialize();
    const raw = await this.storage.read<unknown>(STORAGE_KEY);
    if (!Array.isArray(raw)) return [];
    return raw.filter(isPromptEntry).map((entry) => ({ ...entry }));
  }

  async put(entry: PromptEntry): Promise<void> {
    const entries = await this.list();
    const index = entries.findIndex((item) => item.id === entry.id);
    if (index < 0) entries.push({ ...entry });
    else entries[index] = { ...entry };
    await this.storage.write(STORAGE_KEY, entries);
  }

  async remove(id: string): Promise<void> {
    const entries = (await this.list()).filter((entry) => entry.id !== id);
    await this.storage.write(STORAGE_KEY, entries);
  }
}

function isPromptEntry(value: unknown): value is PromptEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry['id'] === 'string' && typeof entry['name'] === 'string'
    && typeof entry['content'] === 'string' && typeof entry['source'] === 'string'
    && typeof entry['version'] === 'number' && typeof entry['updatedAt'] === 'number';
}
