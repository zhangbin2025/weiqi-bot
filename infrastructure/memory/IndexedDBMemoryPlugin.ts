import { IndexedDBAdapter } from '../storage/adapters/web/IndexedDBAdapter';
import type { MemoryEntry, MemoryExportData, MemoryPlugin, MemoryWriteMode } from '../../application/memory/MemoryPlugin';

interface MemoryDocument {
  id: string;
  content: string;
  updatedAt: number;
}

const DOCUMENT_ID = 'main';
const DB_NAME = 'weiqi-assistant-memory';
const STORE_NAME = 'memory';

/**
 * 默认前端记忆插件。
 * 整份记忆以 Markdown 文档保存，只有 read/write/clear 被明确调用时才访问内容。
 */
export class IndexedDBMemoryPlugin implements MemoryPlugin {
  private readonly storage: IndexedDBAdapter<MemoryDocument>;

  constructor(storage?: IndexedDBAdapter<MemoryDocument>) {
    this.storage = storage ?? new IndexedDBAdapter<MemoryDocument>(DB_NAME, STORE_NAME);
  }

  async initialize(): Promise<void> {
    await this.storage.initialize();
  }

  async listEntries(): Promise<MemoryEntry[]> {
    const document = await this.storage.findById(DOCUMENT_ID);
    if (!document?.content.trim()) return [];
    const occurrences = new Map<string, number>();
    return splitMarkdownSections(document.content).map((content, index) => {
      const title = content.split(/\r?\n/).find((line) => /^#\s+/.test(line))?.replace(/^#\s+/, '').trim()
        || `记忆条目 ${index + 1}`;
      const baseId = slug(title);
      const occurrence = (occurrences.get(baseId) ?? 0) + 1;
      occurrences.set(baseId, occurrence);
      const id = occurrence === 1 ? baseId : `${baseId}-${occurrence}`;
      const plain = content.replace(/^#{1,6}\s+/gm, '').replace(/[`*_>\[\]()-]/g, ' ').replace(/\s+/g, ' ').trim();
      return { id, title, summary: plain.slice(0, 180), content, characterCount: Array.from(content).length };
    });
  }

  async readEntries(ids: readonly string[]): Promise<MemoryEntry[]> {
    if (!ids.length) return [];
    const wanted = new Set(ids);
    return (await this.listEntries()).filter((entry) => wanted.has(entry.id));
  }

  async read(query: string): Promise<string> {
    if (typeof query !== 'string' || !query.trim()) throw new Error('记忆查询关键词不能为空');
    const document = await this.storage.findById(DOCUMENT_ID);
    const content = document?.content ?? '';
    if (query.trim() === '*') return content;
    if (!content.trim()) return '';

    const sections = splitMarkdownSections(content);
    const terms = query.toLocaleLowerCase().split(/[\s，,、；;：:。.!！?？]+/).filter(Boolean);
    const matches = sections.filter((section) => {
      const normalized = section.toLocaleLowerCase();
      return terms.some((term) => normalized.includes(term));
    });
    return matches.join('\n\n');
  }

  async write(content: string, mode: MemoryWriteMode = 'append'): Promise<void> {
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error('记忆内容不能为空');
    }
    const existing = await this.storage.findById(DOCUMENT_ID);
    const nextContent = mode === 'replace' || !existing?.content
      ? content.trim()
      : `${existing.content.trim()}\n\n${content.trim()}`;
    const document: MemoryDocument = {
      id: DOCUMENT_ID,
      content: nextContent,
      updatedAt: Date.now(),
    };
    if (existing) await this.storage.update(DOCUMENT_ID, document);
    else await this.storage.insert(document);
  }

  async clear(): Promise<void> {
    await this.storage.clear();
  }

  async exportData(): Promise<MemoryExportData> {
    const document = await this.storage.findById(DOCUMENT_ID);
    return {
      format: 'weiqi-memory',
      version: 1,
      exportedAt: Date.now(),
      content: document?.content ?? '',
    };
  }

  async importData(data: unknown): Promise<void> {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('记忆文件格式无效');
    }
    const value = data as Record<string, unknown>;
    if (value['format'] !== 'weiqi-memory' || value['version'] !== 1 || typeof value['content'] !== 'string') {
      throw new Error('不支持的记忆文件格式或版本');
    }
    const existing = await this.storage.findById(DOCUMENT_ID);
    if (!value['content']) {
      await this.storage.clear();
      return;
    }
    const document: MemoryDocument = {
      id: DOCUMENT_ID,
      content: value['content'],
      updatedAt: Date.now(),
    };
    if (existing) await this.storage.update(DOCUMENT_ID, document);
    else await this.storage.insert(document);
  }

  async dispose(): Promise<void> {
    await this.storage.destroy();
  }
}

/** 按一级 Markdown 标题切分独立记忆；二级/三级标题保留在同一份研究文档内。查询只返回命中的文档，不会在未命中时回退为全部内容。 */
function slug(value: string): string {
  return value.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 48) || 'memory';
}

function splitMarkdownSections(content: string): string[] {
  const lines = content.split(/\r?\n/);
  const sections: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (/^#\s+/.test(line) && current.some((item) => item.trim())) {
      sections.push(current.join('\n').trim());
      current = [];
    }
    current.push(line);
  }
  if (current.some((item) => item.trim())) sections.push(current.join('\n').trim());
  return sections;
}
