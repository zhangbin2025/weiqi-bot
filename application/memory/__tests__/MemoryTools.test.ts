import { describe, expect, it, vi } from 'vitest';
import { createMemoryToolKit, shouldMountMemoryTools } from '../MemoryTools';
import type { MemoryPlugin } from '../MemoryPlugin';

function memoryStub(): MemoryPlugin {
  return {
    read: vi.fn(async () => '# Project\n\nSaved research'),
    listEntries: vi.fn(async () => []),
    readEntries: vi.fn(async () => []),
    write: vi.fn(async () => undefined),
    clear: vi.fn(async () => undefined),
    exportData: vi.fn(async () => ({ format: 'weiqi-memory', version: 1, exportedAt: 1, content: '' })),
    importData: vi.fn(async () => undefined),
    dispose: vi.fn(async () => undefined),
  };
}

describe('Memory tools', () => {
  it('are mounted only for an explicit memory request', () => {
    expect(shouldMountMemoryTools([{ role: 'user', content: '帮我研究这个项目' }])).toBe(false);
    expect(shouldMountMemoryTools([{ role: 'user', content: '加载 weiqi-bot 的记忆' }])).toBe(true);
    expect(shouldMountMemoryTools([{ role: 'user', content: '把这次研究完整保存下来' }])).toBe(true);
  });

  it('mounts after the user accepts a save suggestion', () => {
    expect(shouldMountMemoryTools([
      { role: 'assistant', content: '这项长期约定建议保存到记忆，需要保存吗？' },
      { role: 'user', content: '好的' },
    ])).toBe(true);
  });

  it('does not mount after an unrelated affirmative response', () => {
    expect(shouldMountMemoryTools([
      { role: 'assistant', content: '要继续吗？' },
      { role: 'user', content: '好的' },
    ])).toBe(false);
  });

  it('reads only the explicitly requested query', async () => {
    const memory = memoryStub();
    const kit = createMemoryToolKit(memory);
    const result = await kit.executors['memory_read']!(JSON.stringify({ query: 'Project A' }));
    expect(memory.read).toHaveBeenCalledWith('Project A');
    expect(result.ok).toBe(true);
  });


  it('binds an explicitly requested memory read to the current session through the host callback', async () => {
    const memory = memoryStub();
    const onExplicitRead = vi.fn(async () => undefined);
    const kit = createMemoryToolKit(memory, onExplicitRead);
    await kit.executors['memory_read']!(JSON.stringify({ query: 'Project A' }));
    expect(onExplicitRead).toHaveBeenCalledWith('Project A');
  });

  it('requires a query instead of silently loading all memory', async () => {
    const kit = createMemoryToolKit(memoryStub());
    await expect(kit.executors['memory_read']!(JSON.stringify({}))).rejects.toThrow('读取全部记忆时传 *');
  });

  it('appends by default and supports explicit replace and clear', async () => {
    const memory = memoryStub();
    const kit = createMemoryToolKit(memory);
    await kit.executors['memory_write']!(JSON.stringify({ content: '# Research\nFull report' }));
    await kit.executors['memory_write']!(JSON.stringify({ content: '# All memory', mode: 'replace' }));
    await kit.executors['memory_clear']!(JSON.stringify({}));
    expect(memory.write).toHaveBeenNthCalledWith(1, '# Research\nFull report', 'append');
    expect(memory.write).toHaveBeenNthCalledWith(2, '# All memory', 'replace');
    expect(memory.clear).toHaveBeenCalledOnce();
  });
});
