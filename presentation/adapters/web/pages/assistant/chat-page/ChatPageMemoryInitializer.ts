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
  try {
    const memory = new IndexedDBMemoryPlugin();
    await memory.initialize();
    const memoryBindings = new MemorySessionBindingStore();
    await memoryBindings.initialize();
    return {
      memoryPlugin: memory,
      memoryBindings,
      memoryToolKit: createMemoryToolKit(memory),
    };
  } catch (error) {
    console.warn('[memory] 本地记忆插件初始化失败：', error);
    return {
      memoryPlugin: undefined,
      memoryBindings: undefined,
      memoryToolKit: undefined,
    };
  }
}
