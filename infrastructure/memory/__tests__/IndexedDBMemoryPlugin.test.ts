/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IndexedDBAdapter } from '../../storage/adapters/web/IndexedDBAdapter';
import { IndexedDBMemoryPlugin } from '../IndexedDBMemoryPlugin';

describe('IndexedDBMemoryPlugin', () => {
  let plugin: IndexedDBMemoryPlugin;

  beforeEach(async () => {
    plugin = new IndexedDBMemoryPlugin(new IndexedDBAdapter('memory-plugin-test', 'memory'));
    await plugin.initialize();
  });

  afterEach(async () => {
    await plugin.clear();
    await plugin.dispose();
  });

  it('starts empty and does not create content automatically', async () => {
    expect(await plugin.read('*')).toBe('');
  });

  it('appends and replaces the full Markdown memory document', async () => {
    await plugin.write('# Project A\n\nArchitecture notes');
    await plugin.write('## Decisions\n\nUse a single current task.');
    expect(await plugin.read('*')).toContain('Architecture notes');
    expect(await plugin.read('*')).toContain('Use a single current task.');

    await plugin.write('# Replacement\n\nNew content', 'replace');
    expect(await plugin.read('*')).toBe('# Replacement\n\nNew content');
  });

  it('returns only matching Markdown sections for a query', async () => {
    await plugin.write('# Project A\n\n## Architecture\n\nArchitecture details\n\n## Testing\n\nRun unit tests.\n\n# Project B\n\nSeparate project notes.');
    expect(await plugin.read('Architecture')).toContain('Architecture details');
    expect(await plugin.read('Architecture')).toContain('Run unit tests.');
    expect(await plugin.read('Architecture')).not.toContain('Separate project notes.');
    expect(await plugin.read('not-present')).toBe('');
  });


  it('lists independent entries with stable IDs and accurate Unicode character counts', async () => {
    await plugin.write('# 围棋项目\n\n中文记忆 😀\n\n# 开发约定\n\nUse local commits.');
    const entries = await plugin.listEntries();
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ title: '围棋项目', characterCount: Array.from('# 围棋项目\n\n中文记忆 😀').length });
    expect(entries[1]?.title).toBe('开发约定');
    expect(await plugin.readEntries([entries[1]!.id])).toEqual([entries[1]]);
  });

  it('stores typed tool and project knowledge as entries in the same memory library', async () => {
    const tool = await plugin.writeEntry({
      kind: 'tool-module',
      moduleId: 'github',
      sourceSessionId: 'session-a',
      title: '工具知识：github',
      summary: '本会话成功加载过 GitHub 模块',
      content: '模块 ID：github',
    });
    const project = await plugin.writeEntry({
      kind: 'project',
      sourceSessionId: 'session-a',
      title: '围棋机器人项目',
      summary: '项目架构与开发约束',
      content: '项目使用 TypeScript，优先保持模块职责清晰。',
    });

    expect(tool).toMatchObject({ kind: 'tool-module', moduleId: 'github', sourceSessionId: 'session-a' });
    expect(project).toMatchObject({ kind: 'project', sourceSessionId: 'session-a' });
    expect(await plugin.listEntries()).toHaveLength(2);
    expect(await plugin.read('*')).not.toContain('weiqi-memory-entry');

    const updated = await plugin.writeEntry({
      kind: 'tool-module',
      moduleId: 'github',
      sourceSessionId: 'session-a',
      title: 'GitHub 工具知识',
      summary: 'GitHub 模块已成功加载',
      content: '模块 ID：github',
    });
    expect(updated.id).toBe(tool.id);
    expect(await plugin.listEntries()).toHaveLength(2);
    expect((await plugin.readEntries([tool.id]))[0]?.summary).toBe('GitHub 模块已成功加载');
  });

  it('deletes one entry without affecting neighboring entries', async () => {
    await plugin.write('# First\\n\\nKeep this\\n\\n# Second\\n\\nDelete this\\n\\n# Third\\n\\nKeep this too');
    const entries = await plugin.listEntries();
    await plugin.deleteEntry(entries[1]!.id);
    expect((await plugin.listEntries()).map((entry) => entry.title)).toEqual(['First', 'Third']);
    expect(await plugin.read('*')).not.toContain('Delete this');
    expect(await plugin.read('*')).toContain('Keep this too');
  });

  it('deletes the only remaining entry and removes the memory document', async () => {
    await plugin.write('# Only entry\\n\\nContent');
    const [entry] = await plugin.listEntries();
    await plugin.deleteEntry(entry!.id);
    expect(await plugin.listEntries()).toEqual([]);
    expect(await plugin.read('*')).toBe('');
  });

  it('exports and imports the complete memory document', async () => {
    await plugin.write('# Research\n\nFull research content');
    const exported = await plugin.exportData();
    expect(exported).toMatchObject({
      format: 'weiqi-memory',
      version: 1,
      content: '# Research\n\nFull research content',
    });

    await plugin.clear();
    await plugin.importData(exported);
    expect(await plugin.read('*')).toBe('# Research\n\nFull research content');
  });

  it('rejects unsupported import formats without changing stored memory', async () => {
    await plugin.write('# Existing\n\nKeep me');
    await expect(plugin.importData({ format: 'other', version: 1, content: 'bad' }))
      .rejects.toThrow('不支持的记忆文件格式或版本');
    expect(await plugin.read('*')).toContain('Keep me');
  });
});
