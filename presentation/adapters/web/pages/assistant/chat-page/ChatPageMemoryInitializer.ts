import { IndexedDBMemoryPlugin } from '../../../../../../infrastructure/memory/IndexedDBMemoryPlugin';
import { MemorySessionBindingStore } from '../../../../../../infrastructure/memory/MemorySessionBindingStore';
import { createMemoryToolKit } from '../../../../../../application/memory/MemoryTools';
import type { MemoryPlugin } from '../../../../../../application/memory/MemoryPlugin';

export interface ChatPageMemoryResult {
  memoryPlugin: MemoryPlugin | undefined;
  memoryBindings: MemorySessionBindingStore | undefined;
  memoryToolKit: ReturnType<typeof createMemoryToolKit> | undefined;
}

/** 初始化本地记忆能力；失败时整体降级为未启用，不阻塞对话页。 */
export async function initializeChatPageMemory(): Promise<ChatPageMemoryResult> {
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
    // 初始化后半段失败时，前面已打开的 IndexedDB 连接也必须释放。
    await Promise.allSettled([
      ...(memoryBindings ? [memoryBindings.dispose()] : []),
      ...(memory ? [memory.dispose()] : []),
    ]);
    console.warn('[memory] 本地记忆插件初始化失败：', error);
    return {
      memoryPlugin: undefined,
      memoryBindings: undefined,
      memoryToolKit: undefined,
    };
  }
}
