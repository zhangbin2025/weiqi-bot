/**
 * @fileoverview Game 服务实现
 */

import type { IGameService, GameServiceResult, FetchProgressCallback } from './IGameService';
import type { IGameProvider } from './providers/base/IProvider';
import type { NetworkManager } from '../../infrastructure/network/core/NetworkManager';
import type { ISnifferProvider } from '../../infrastructure/network/interfaces/ISnifferProvider';
import type { IUserContext } from '../../infrastructure/network/interfaces/IUserContext';
import type { IGameHistoryStorage, GameHistoryIndex } from './IGameHistoryStorage';
import type { IDocumentStorage } from '../../infrastructure/storage/interfaces/IDocumentStorage';
import type { OgsPlayerCacheEntry } from './GameOgsHelper';
import type { IGameArchiveCache } from './IGameArchiveCache';
import type { IConfigProvider } from '../../infrastructure/config/interfaces/IConfigProvider';
import type { IGameConfig } from '../../infrastructure/config/schemas/GameConfigSchema';
import { GameProviderRegistry } from './GameProviderRegistry';
import { DefaultGameStrategy, type IGameStrategy } from './GameStrategy';
import { GameFetchHelper } from './GameFetchHelper';
import { GameFoxwqHelper } from './GameFoxwqHelper';
import { GameOgsHelper } from './GameOgsHelper';
import type { ILibraryChunkStore } from './GameProviderRegistry';
import type { KatagoSgfEntry } from './providers/katago/types';

export interface IGameServiceOptions {
  strategy?: IGameStrategy;
  archiveCache?: IGameArchiveCache;
  historyStorage?: IGameHistoryStorage;
  snifferProvider?: ISnifferProvider;
  userContext?: IUserContext;
  configProvider?: IConfigProvider;
  proxyUrl?: string;
  ogsPlayerCache?: IDocumentStorage<OgsPlayerCacheEntry> | undefined;
  /** 内置题库分块的持久化缓存（Web 端注入，刷新页面不必重新下载块） */
  libraryChunkStore?: ILibraryChunkStore | undefined;
}

export class GameService implements IGameService {
  private registry: GameProviderRegistry;
  private fetchHelper: GameFetchHelper;
  private foxwqHelper: GameFoxwqHelper;
  private ogsHelper: GameOgsHelper;
  private config: IGameConfig | null = null;
  private configProvider: IConfigProvider | null = null;
  private historyStorage?: IGameHistoryStorage | undefined;

  constructor(
    private readonly network: NetworkManager,
    options?: IGameServiceOptions
  ) {
    this.configProvider = options?.configProvider ?? null;
    this.historyStorage = options?.historyStorage ?? undefined;

    this.registry = new GameProviderRegistry(network, {
      snifferProvider: options?.snifferProvider,
      historyStorage: options?.historyStorage,
      proxyUrl: options?.proxyUrl,
      libraryChunkStore: options?.libraryChunkStore,
    });

    const strategy = options?.strategy ?? new DefaultGameStrategy({
      snifferProvider: options?.snifferProvider
    });

    this.fetchHelper = new GameFetchHelper({
      registry: this.registry,
      strategy,
      archiveCache: options?.archiveCache,
      historyStorage: options?.historyStorage,
      userContext: options?.userContext,
    });

    this.foxwqHelper = new GameFoxwqHelper({
      registry: this.registry,
      archiveCache: options?.archiveCache,
      historyStorage: options?.historyStorage,
    });

    this.ogsHelper = new GameOgsHelper({
      network,
      archiveCache: options?.archiveCache,
      historyStorage: options?.historyStorage,
      playerCache: options?.ogsPlayerCache,
    });
  }

  async fetch(url: string, forceRefresh?: boolean, timeout?: number): Promise<GameServiceResult> {
    return this.fetchHelper.fetch(url, forceRefresh, timeout);
  }

  async fetchMany(
    urls: string[],
    onProgress?: (completed: number, total: number) => void,
  ): Promise<GameServiceResult[]> {
    return this.fetchHelper.fetchMany(urls, onProgress);
  }

  canHandle(url: string): boolean {
    return this.classifyUrl(url) === 'supported';
  }

  classifyUrl(url: string): 'supported' | 'unavailable' | 'unknown' {
    return this.fetchHelper.classifyUrl(url);
  }

  async listPlayerGames(player: string, count?: number): Promise<string[]> {
    return this.foxwqHelper.listPlayerGames(player, count);
  }

  async listPublicGames(date?: string, count?: number, source?: string): Promise<string[]> {
    if (source === 'ogs') {
      return this.ogsHelper.listProGamesWithAiReview(date ?? new Date().toISOString().slice(0, 10), count ?? 20);
    }
    if (source === 'katago') {
      const katago = this.registry.getKatagoProvider();
      return katago.listPublicGames(date, count);
    }
    if (source === 'lib') {
      // 内置棋谱：decision / joseki 使用 ai-review；date 参数在本库中固定为「全部」（忽略）
      const libArchive = this.registry.getLibraryArchiveProvider();
      return libArchive.listPublicGames('ai-review', undefined, count);
    }
    // 默认 foxwq
    return this.foxwqHelper.listPublicGames(date, count);
  }

  async listLibraryGameItems(category: string, count?: number): Promise<Array<{ source: string; title: string; subtitle: string; date: string; url: string }>> {
    return this.registry.getLibraryProvider().listGameItems(category, count);
  }

  async listLibraryDates(category: string): Promise<string[]> {
    return this.registry.getLibraryArchiveProvider().listDates(category);
  }

  async fetchByChessIds(
    chessids: string[],
    options?: { onProgress?: FetchProgressCallback }
  ): Promise<GameServiceResult[]> {
    return this.foxwqHelper.fetchByChessIds(chessids, options);
  }

  async listOgsPlayerGames(username: string, count?: number): Promise<string[]> {
    return this.ogsHelper.listPlayerGames(username, count);
  }

  async fetchOgsPlayerGames(
    username: string,
    count?: number,
    options?: { onProgress?: FetchProgressCallback }
  ): Promise<GameServiceResult[]> {
    const opts: { onProgress?: FetchProgressCallback; fetchFn: (url: string) => Promise<GameServiceResult> } = {
      fetchFn: async (url: string) => this.fetch(url),
    };
    if (options?.onProgress) opts.onProgress = options.onProgress;
    return this.ogsHelper.fetchPlayerGames(username, count, opts);
  }

  getSupportedProviders(): string[] {
    return this.registry.getSupportedProviders();
  }

  registerProvider(provider: IGameProvider): void {
    this.registry.register(provider);
  }

  unregisterProvider(name: string): void {
    this.registry.unregister(name);
  }

  /**
   * 按归档ID获取棋谱内容
   */
  async getByArchiveId(archiveId: string): Promise<string | null> {
    if (!this.historyStorage) return null;
    
    const index = await this.historyStorage.findById(archiveId);
    if (!index) return null;
    
    const content = await this.historyStorage.readContent(index.path);
    return typeof content === 'string' ? content : null;
  }

  /**
   * 按归档ID获取索引信息（含 metadata.url 等元数据）
   */
  async getArchiveIndex(archiveId: string): Promise<GameHistoryIndex | null> {
    if (!this.historyStorage) return null;
    return this.historyStorage.findById(archiveId);
  }

  /**
   * 获取 KataGo Archive 棋谱（从 tar.bz2 解压）
   */
  async fetchKatagoGames(date: string, limit?: number): Promise<KatagoSgfEntry[]> {
    const katago = this.registry.getKatagoProvider();
    return katago.fetchGamesByDate(date, limit);
  }

  /**
   * 获取 KataGo Archive 可用日期列表
   */
  async listKatagoArchiveDates(count?: number): Promise<Array<{ date: string; url: string }>> {
    const katago = this.registry.getKatagoProvider();
    return katago.listArchiveDates(count);
  }

  /**
   * 获取配置（延迟加载）
   */
  private async getConfig(): Promise<IGameConfig> {
    if (!this.config) {
      if (this.configProvider) {
        this.config = await this.configProvider.getModuleConfig<IGameConfig>('game');
      } else {
        // 默认配置
        this.config = {
          proxyUrl: 'https://api.weiqi.lol',
          foxwqBaseUrl: 'https://newframe.foxwq.com/cgi',
          foxwqChessBaseUrl: 'https://h5.foxwq.com/yehuDiamond/chessbook_local',
          foxwqPublicQipuUrl: 'https://www.foxwq.com/qipu.html',
          ogsApiUrl: 'https://online-go.com/api/v1',
          weiqi101BaseUrl: 'https://www.101weiqi.com',
          enableWebSocket: true,
          timeout: 30000,
          txwqApiUrl: 'https://h5.txwq.qq.com',
          yikeBaseUrl: 'https://home.yikeweiqi.com',
          weiqi1919BaseUrl: 'https://m.19x19.com',
          izisBaseUrl: 'http://app.izis.cn',
          xinboduiyiBaseUrl: 'https://www.xinboduiyi.com',
          shoutanApiUrl: 'https://v.dzqzd.com/Kifu/Details',
          yichengApiUrl: 'http://client.eweiqi.com/gibo/gibo_load_data.php',
          yikeShaoerApiUrl: 'https://mo.yikeweiqi.com/yikemo/anon/ayalyse/init',
          yuanluoboApiUrl: 'https://jupiter.yuanluobo.com/r2/chess/wq/sdr/v3/record/detail',
          gameCacheTTL: 3600000,
          // 无读取方的历史遗留开关，与其他模块口径一致设为 false。
          // 内容不变的棋谱 SGF 归档缓存由 GameArchiveCache 独立管理并保留，
          // 不受此开关影响（URL → archiveId → SGF，直播 URL 本来就跳过）。
          enableGameCache: false,
        };
      }
    }
    return this.config;
  }
}
