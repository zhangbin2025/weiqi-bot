/** 记忆插件的宿主契约；普通记忆遵循用户指令，结构化知识由宿主按会话绑定管理。 */
export type MemoryWriteMode = 'append' | 'replace';

export type MemoryEntryKind = 'note' | 'tool-module' | 'project';

export interface MemoryEntry {
  id: string;
  title: string;
  summary: string;
  content: string;
  characterCount: number;
  kind: MemoryEntryKind;
  moduleId?: string;
  sourceSessionId?: string;
}

export interface SessionMemoryContext {
  projectContext: string;
  toolModules: string[];
}

export interface MemoryExportData {
  format: 'weiqi-memory';
  version: 1;
  exportedAt: number;
  content: string;
}

export interface MemoryPlugin {
  /** 按用户指定的关键词读取匹配片段；只有用户明确要求全部时传 '*'。 */
  read(query: string): Promise<string>;
  /** 列出独立记忆条目；不改变现有 Markdown 导入导出格式。 */
  listEntries(): Promise<MemoryEntry[]>;
  /** 读取指定条目的完整内容。 */
  readEntries(ids: readonly string[]): Promise<MemoryEntry[]>;
  /** append 追加内容；replace 替换整个记忆文档。 */
  write(content: string, mode?: MemoryWriteMode): Promise<void>;
  /** 宿主写入带类型的知识条目；同一会话的同一工具模块/项目知识会被更新。 */
  writeEntry(entry: Omit<MemoryEntry, 'id' | 'characterCount'>): Promise<MemoryEntry>;
  /** 删除单条记忆正文。 */
  deleteEntry(id: string): Promise<void>;
  /** 清空全部记忆。 */
  clear(): Promise<void>;
  /** 标准 JSON 交换格式，供插件面板导出/导入。 */
  exportData(): Promise<MemoryExportData>;
  importData(data: unknown): Promise<void>;
  dispose(): Promise<void>;
}
