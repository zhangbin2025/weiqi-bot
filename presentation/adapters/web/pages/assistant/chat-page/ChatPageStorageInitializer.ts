import { ChatHistoryManager } from '../../../../../../application/assistant/ChatHistoryManager';
import { ChatSessionIndex, type ChatSessionSummary } from '../../../../../../application/assistant/ChatSessionIndex';
import { IndexedDBChatAttachmentStore } from '../../../../../../infrastructure/storage/adapters/web/IndexedDBChatAttachmentStore';
import { openDatabase } from '../../../../../../infrastructure/storage/adapters/web/IndexedDBHelper';
import { FavoriteService } from '../../../../../../services/favorite/FavoriteService';
import { IndexedDBAdapter } from '../../../../../../infrastructure/storage/adapters/web/IndexedDBAdapter';
import { getKvKit, type KvKit } from '../../../../../../application/skill/kv/KvKit';
import { RemoteMcpToolKitProvider } from '../../../../../../infrastructure/mcp/RemoteMcpToolKitProvider';
import { GitHubToolKitProvider } from '../../../../../../infrastructure/github/GitHubToolKitProvider';

export interface ChatPageStorageConfig {
  dbName: string;
  dbStore: string;
  chatCategory: string;
}

export interface ChatPageStorageResult {
  kvKit: KvKit;
  history: ChatHistoryManager;
  remoteToolKitProvider: RemoteMcpToolKitProvider;
  githubToolKitProvider: GitHubToolKitProvider;
}

/** 初始化对话页共享的本地存储、会话历史与宿主工具客户端。 */
export async function initializeChatPageStorage(
  config: ChatPageStorageConfig,
  onToolClientsReady: (clients: Pick<ChatPageStorageResult, 'kvKit' | 'remoteToolKitProvider' | 'githubToolKitProvider'>) => Promise<void>,
): Promise<ChatPageStorageResult> {
  // 先一次性创建同库中的收藏与会话索引 store，再打开长期业务连接。
  // 否则后续创建索引 store 会升级数据库版本，并触发收藏连接的 versionchange 关闭。
  const schemaDb = await openDatabase(config.dbName, [config.dbStore, 'chat-session-index']);
  schemaDb.close();

  const storage = new IndexedDBAdapter<{
    id: string;
    category: string;
    key: string;
    createdAt: number;
  }>(config.dbName, config.dbStore);
  await storage.initialize();

  const kvKit = getKvKit();
  const remoteToolKitProvider = new RemoteMcpToolKitProvider(kvKit.service);
  const githubToolKitProvider = new GitHubToolKitProvider(kvKit.service);
  await onToolClientsReady({ kvKit, remoteToolKitProvider, githubToolKitProvider });

  const attachmentStore = new IndexedDBChatAttachmentStore();
  await attachmentStore.initialize();
  const indexStorage = new IndexedDBAdapter<ChatSessionSummary>(config.dbName, 'chat-session-index');
  await indexStorage.initialize();
  const history = new ChatHistoryManager(
    new FavoriteService(storage),
    config.chatCategory,
    (sessionId) => kvKit.service.clearSession(sessionId),
    attachmentStore,
    new ChatSessionIndex(indexStorage),
  );

  return { kvKit, history, remoteToolKitProvider, githubToolKitProvider };
}
