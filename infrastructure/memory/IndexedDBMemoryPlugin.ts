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

/** 默认前端记忆插件；普通 Markdown 与宿主结构化知识共用同一份文档。 */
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
    return splitMarkdownSections(document.content).map((rawContent, index) => {
      const metadata = readEntryMetadata(rawContent);
      const content = stripEntryMetadata(rawContent);
      const title = content.split(/\r?\n/).find((line) => /^#\s+/.test(line))?.replace(/^#\s+/, '').trim()
        || ('记忆条目 ' + (index + 1));
      const baseId = slug(title);
      const occurrence = (occurrences.get(baseId) ?? 0) + 1;
      occurrences.set(baseId, occurrence);
      const id = metadata.kind !== 'note' && metadata.sourceSessionId
        ? 'knowledge:' + metadata.kind + ':' + metadata.sourceSessionId + ':' + (metadata.moduleId ?? '')
        : occurrence === 1 ? baseId : (baseId + '-' + occurrence);
      const plain = content.replace(/^#{1,6}\s+/gm, '').replace(/[*_>\[\]()-]/g, ' ').replace(/\s+/g, ' ').trim();
      const summaryLine = content.split(/\r?\n/).find((line) => /^>\s+/.test(line));
      return {
        id,
        title,
        summary: (summaryLine?.replace(/^>\s+/, '') || plain).slice(0, 180),
        content,
        characterCount: Array.from(content).length,
        kind: metadata.kind,
        ...(metadata.moduleId ? { moduleId: metadata.moduleId } : {}),
        ...(metadata.sourceSessionId ? { sourceSessionId: metadata.sourceSessionId } : {}),
      };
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
    if (query.trim() === '*') return splitMarkdownSections(content).map(stripEntryMetadata).join('\n\n');
    if (!content.trim()) return '';
    const sections = splitMarkdownSections(content);
    const terms = query.toLocaleLowerCase().split(/[\s，,、；;：:。.!！?？]+/).filter(Boolean);
    return sections.filter((section) => terms.some((term) => stripEntryMetadata(section).toLocaleLowerCase().includes(term)))
      .map(stripEntryMetadata).join('\n\n');
  }

  async write(content: string, mode: MemoryWriteMode = 'append'): Promise<void> {
    if (typeof content !== 'string' || !content.trim()) throw new Error('记忆内容不能为空');
    const existing = await this.storage.findById(DOCUMENT_ID);
    const nextContent = mode === 'replace' || !existing?.content
      ? content.trim()
      : existing.content.trim() + '\n\n' + content.trim();
    const document: MemoryDocument = { id: DOCUMENT_ID, content: nextContent, updatedAt: Date.now() };
    if (existing) await this.storage.update(DOCUMENT_ID, document);
    else await this.storage.insert(document);
  }

  async writeEntry(entry: Omit<MemoryEntry, 'id' | 'characterCount'>): Promise<MemoryEntry> {
    if (!entry.title.trim() || !entry.content.trim()) throw new Error('记忆标题和内容不能为空');
    const existing = await this.storage.findById(DOCUMENT_ID);
    const sections = splitMarkdownSections(existing?.content ?? '');
    const metadata = {
      kind: entry.kind,
      ...(entry.moduleId ? { moduleId: entry.moduleId } : {}),
      ...(entry.sourceSessionId ? { sourceSessionId: entry.sourceSessionId } : {}),
    };
    const marker = '<!-- weiqi-memory-entry:' + JSON.stringify(metadata) + ' -->';
    const title = entry.title.trim().replace(/[\r\n]+/g, ' ');
    const summary = entry.summary.trim().replace(/[\r\n]+/g, ' ');
    const body = entry.content.trim().replace(/^# (?=\S)/gm, '## ');
    const section = ['# ' + title, marker, '> ' + summary, body].join('\n\n');
    const index = sections.findIndex((value) => {
      const current = readEntryMetadata(value);
      return current.kind === entry.kind
        && current.moduleId === entry.moduleId
        && current.sourceSessionId === entry.sourceSessionId;
    });
    if (index >= 0) sections[index] = section;
    else sections.push(section);
    const nextContent = sections.join('\n\n');
    if (existing) await this.storage.update(DOCUMENT_ID, { ...existing, content: nextContent, updatedAt: Date.now() });
    else await this.storage.insert({ id: DOCUMENT_ID, content: nextContent, updatedAt: Date.now() });
    const saved = (await this.listEntries()).find((value) => value.kind === entry.kind
      && value.moduleId === entry.moduleId && value.sourceSessionId === entry.sourceSessionId);
    if (!saved) throw new Error('记忆条目保存后无法读取');
    return saved;
  }

  async deleteEntry(id: string): Promise<void> {
    const existing = await this.storage.findById(DOCUMENT_ID);
    if (!existing) return;
    const [entries, sections] = await Promise.all([this.listEntries(), Promise.resolve(splitMarkdownSections(existing.content))]);
    const index = entries.findIndex((entry) => entry.id === id);
    if (index < 0) return;
    sections.splice(index, 1);
    const content = sections.join('\\n\\n');
    if (content.trim()) await this.storage.update(DOCUMENT_ID, { ...existing, content, updatedAt: Date.now() });
    else await this.storage.delete(DOCUMENT_ID);
  }

  async clear(): Promise<void> { await this.storage.clear(); }

  async exportData(): Promise<MemoryExportData> {
    const document = await this.storage.findById(DOCUMENT_ID);
    return { format: 'weiqi-memory', version: 1, exportedAt: Date.now(), content: document?.content ?? '' };
  }

  async importData(data: unknown): Promise<void> {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('记忆文件格式无效');
    const value = data as Record<string, unknown>;
    if (value['format'] !== 'weiqi-memory' || value['version'] !== 1 || typeof value['content'] !== 'string') {
      throw new Error('不支持的记忆文件格式或版本');
    }
    const existing = await this.storage.findById(DOCUMENT_ID);
    if (!value['content']) { await this.storage.clear(); return; }
    const document: MemoryDocument = { id: DOCUMENT_ID, content: value['content'], updatedAt: Date.now() };
    if (existing) await this.storage.update(DOCUMENT_ID, document);
    else await this.storage.insert(document);
  }

  async dispose(): Promise<void> { await this.storage.destroy(); }
}

function readEntryMetadata(content: string): { kind: MemoryEntry['kind']; moduleId?: string; sourceSessionId?: string } {
  const marker = content.match(/^<!-- weiqi-memory-entry:(\{.*\}) -->$/m);
  if (!marker) return { kind: 'note' };
  try {
    const value = JSON.parse(marker[1]!) as Record<string, unknown>;
    const kind = value['kind'];
    if (kind !== 'tool-module' && kind !== 'project') return { kind: 'note' };
    return {
      kind,
      ...(typeof value['moduleId'] === 'string' ? { moduleId: value['moduleId'] } : {}),
      ...(typeof value['sourceSessionId'] === 'string' ? { sourceSessionId: value['sourceSessionId'] } : {}),
    };
  } catch { return { kind: 'note' }; }
}

function stripEntryMetadata(content: string): string {
  return content.replace(/^<!-- weiqi-memory-entry:\{.*\} -->\r?\n?/m, '').trim();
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

function slug(value: string): string {
  return value.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 48) || 'memory';
}
