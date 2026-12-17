import { IndexedDBMemoryPlugin } from '../../../../../../infrastructure/memory/IndexedDBMemoryPlugin';
import { MemorySessionBindingStore } from '../../../../../../infrastructure/memory/MemorySessionBindingStore';
import { createMemoryToolKit } from '../../../../../../application/memory/MemoryTools';
import type { MemoryPlugin } from '../../../../../../application/memory/MemoryPlugin';

export interface ChatPageMemoryResult {
  memoryPlugin: MemoryPlugin | undefined;
  memoryBindings: MemorySessionBindingStore | undefined;
  memoryToolKit: ReturnType<typeof createMemoryToolKit> | undefined;
}

/** 初始化本地记忆能力；遇到瞬时 IndexedDB 失败时自动重试一次，不阻塞其他聊天能力。 */
export async function initializeChatPageMemory(): Promise<ChatPageMemoryResult> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    let memory: IndexedDBMemoryPlugin | undefined;
    let memoryBindings: MemorySessionBindingStore | undefined;
    try {
      memory = new IndexedDBMemoryPlugin();
      await memory.initialize();
      memoryBindings = new MemorySessionBindingStore();
      await memoryBindings.initialize();
      return {
        memoryPlugin: memory,
        memoryBindings,
        memoryToolKit: createMemoryToolKit(memory),
      };
    } catch (error) {
      lastError = error;
      await Promise.allSettled([
        ...(memoryBindings ? [memoryBindings.dispose()] : []),
        ...(memory ? [memory.dispose()] : []),
      ]);
      console.warn(`[memory] 本地记忆插件初始化失败（第 ${attempt}/2 次）：`, error);
    }
  }
  console.error('[memory] 本地记忆插件重试后仍不可用：', lastError);
  return {
    memoryPlugin: undefined,
    memoryBindings: undefined,
    memoryToolKit: undefined,
  };
}
