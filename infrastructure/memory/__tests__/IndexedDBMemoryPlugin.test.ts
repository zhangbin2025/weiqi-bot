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
