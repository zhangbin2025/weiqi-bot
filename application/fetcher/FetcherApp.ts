/**
 * 棋谱下载应用编排器
 * @module application/fetcher/FetcherApp
 */
import type { IGameService, GameServiceResult } from '../../services/game';
import type { IFavoriteService, IFavoriteItem } from '../../services/favorite';
import type { IExportService, ExportResult } from '../../services/export';
import type { IShareService } from '../../services/share';
import type { FetcherResult, FetcherBookmark, ShareResult, FetcherFetchOptions, LatestGameItem } from './types';
import { parseSGF, coordToPos } from '../../domain/sgf';
import { OgsLiveProvider } from '../../services/game/providers/ogs/OgsLiveProvider';
import type { NetworkManager } from '../../infrastructure/network/core/NetworkManager';
import { YikeLiveProvider } from '../../services/game/providers/yike/YikeLiveProvider';
/**
 * 棋谱下载应用编排器
 * @description 组合 GameService、FavoriteService、ShareService 完成棋谱下载、收藏管理与分享
 */
export class FetcherApp {
  private readonly CATEGORY = 'fetcher';
  private readonly ogsLive: OgsLiveProvider;
  private readonly yikeLive: YikeLiveProvider;
  constructor(
    private readonly gameService: IGameService,
    private readonly exportService: IExportService,
    private readonly favoriteService?: IFavoriteService,
    private readonly shareService?: IShareService,
    network?: NetworkManager,
  ) {
    this.ogsLive = new OgsLiveProvider();
    this.yikeLive = new YikeLiveProvider(network);
  }
  /** 使用 Fetcher 的 Provider 规则分类 URL；只识别，不发起下载。 */
  classifyUrl(url: string): 'supported' | 'unavailable' | 'unknown' {
    return this.gameService.classifyUrl?.(url) ?? (this.gameService.canHandle(url) ? 'supported' : 'unknown');
  }

  async fetch(url: string, options?: FetcherFetchOptions): Promise<FetcherResult> {
    const gameResult = await this.gameService.fetch(url);
    const result = this.transformResult(gameResult);
    if (result.success && this.favoriteService && !options?.live) {
      const urlHash = this.hashUrl(url);  // 使用 URL 哈希作为 key
      result.bookmarkId = await this.favoriteService.addFavorite(
        this.CATEGORY, urlHash,
        this.extractBookmarkData(result),
        `${result.metadata.black} vs ${result.metadata.white}`
      );
    }
    return result;
  }
  async getBookmarks(): Promise<FetcherBookmark[]> {
    if (!this.favoriteService) return [];
    const items = await this.favoriteService.getFavorites({ category: this.CATEGORY });
    return items.map((i) => this.toBookmark(i));
  }
  async clearBookmarks(): Promise<void> {
    await this.favoriteService?.clear(this.CATEGORY);
  }
  async removeBookmark(id: string): Promise<void> {
    await this.favoriteService?.removeFavorite(id);
  }
  async isBookmarked(url: string): Promise<boolean> {
    const urlHash = this.hashUrl(url);  // 使用 URL 哈希查询
    return this.favoriteService?.isFavorited(this.CATEGORY, urlHash) ?? false;
  }
  async getArchiveContent(archiveId: string): Promise<string | null> {
    return this.gameService.getByArchiveId(archiveId);
  }
  async downloadSGF(archiveId: string, gameName: string): Promise<ExportResult> {
    const sgf = await this.gameService.getByArchiveId(archiveId);
    if (!sgf) return { success: false, error: '棋谱内容未找到' };
    return this.exportService.exportSGF(sgf, gameName);
  }
  /**
   * 生成分享链接
   * @description 分享的对象是「链接」，不是棋谱内容：
   *   1. 来源 URL 是 http(s)（野狐 / OGS / 101 等在线来源）→ 直接分享该链接
   *   2. 来源 URL 是内置棋谱库 lib://... → 同样直接分享（内置库链接即分享对象）
   *   3. 其余（archive: 本地导入、归档无 URL）→ 才用 SGF 内容编码成分享链接兜底
   * @param archiveId 归档 ID
   * @param sourceUrl 已知的来源 URL（可选；传入可省一次归档索引查询）
   */
  async generateShareUrl(archiveId: string, sourceUrl?: string): Promise<ShareResult> {
    const url = sourceUrl ?? (await this.getArchiveUrl(archiveId));
    // 1 & 2. 在线来源链接与内置棋谱库链接都直接分享
    if (url && /^(https?:\/\/|lib:\/\/)/i.test(url)) {
      return { success: true, shareUrl: url };
    }
    // 3. 没有可分享的链接时，才退回到 SGF 内容编码
    return this.buildShareUrlFromSgf(archiveId);
  }

  /** 取归档记录的来源 URL（不存在返回 null） */
  private async getArchiveUrl(archiveId: string): Promise<string | null> {
    if (typeof this.gameService.getArchiveIndex !== 'function') return null;
    try {
      const index = await this.gameService.getArchiveIndex(archiveId);
      if (!index) return null;
      const meta = index.metadata as Record<string, unknown> | undefined;
      const url = meta?.['url'];
      return typeof url === 'string' && url ? url : null;
    } catch {
      return null;
    }
  }

  /** 用归档的 SGF 内容编码成分享链接（无可分享链接时的兜底） */
  private async buildShareUrlFromSgf(archiveId: string): Promise<ShareResult> {
    if (!this.shareService) return { success: false, error: '分享服务未配置' };
    const sgf = await this.gameService.getByArchiveId(archiveId);
    if (!sgf) return { success: false, error: '棋谱内容未找到' };
    const parseResult = parseSGF(sgf);
    if (parseResult.moves.length === 0) return { success: false, error: '棋谱解析失败或无手数' };
    const moves = parseResult.moves.map(m => {
      const pos = coordToPos(m.coord);
      return { color: m.color, x: pos!.x, y: pos!.y };
    });
    const shareUrl = this.shareService.generateShareUrl(moves, parseResult.gameInfo.boardSize, parseResult.gameInfo.handicap);
    if (!shareUrl) return { success: false, error: '分享链接生成失败' };
    return { success: true, shareUrl };
  }

  /**
   * 获取最新棋谱列表
   * @param source - 来源 ('foxwq' | 'weiqi101' | 'goproblems' | 'ogs-puzzle' | 'yike-live' | 'ogs-live')
   * @param count - 数量
   * @returns 最新棋谱列表
   */
  async fetchLatestGames(source: string, count: number = 20, keyword?: string): Promise<LatestGameItem[]> {
    try {
      const kw = keyword?.trim() || '';
      if (source === 'foxwq') {
        const foxwq = this.gameService as any;
        const registry = foxwq?.registry;
        if (!registry) return [];
        const provider = registry.getFoxwqProvider?.();
        if (!provider) return [];
        const qipus = await provider.fetchPublicQipuList(undefined, kw || undefined, count);
        return qipus.slice(0, count).map((q: any) => ({
          source: 'foxwq',
          title: q.title,
          date: q.date,
          url: q.url,
        }));
      } else if (source === 'weiqi101') {
        const foxwq = this.gameService as any;
        const registry = foxwq?.registry;
        if (!registry) return [];
        // Get weiqi101 provider from registry
        const providers = registry.getProviders?.();
        const provider = providers?.get('weiqi101');
        if (!provider || typeof (provider as any).fetchQdayList !== 'function') return [];
        const items = await (provider as any).fetchQdayList(count, kw || undefined);
        return items.map((item: any) => ({
          source: 'weiqi101',
          title: item.title,
          subtitle: item.subtitle,
          date: item.date,
          url: item.url,
        }));
      } else if (source === "goproblems") {
        const foxwq = this.gameService as any;
        const registry = foxwq?.registry;
        if (!registry) return [];
        const providers = registry.getProviders?.();
        const provider = providers?.get("goproblems");
        if (!provider || typeof (provider as any).fetchProblemList !== "function") return [];
        const items = await (provider as any).fetchProblemList(count, kw || undefined);
        return items.map((item: any) => ({
          source: "goproblems",
          title: item.title,
          subtitle: item.subtitle,
          date: item.date,
          url: item.url,
        }));
      } else if (source === "ogs-puzzle") {
        const foxwq = this.gameService as any;
        const registry = foxwq?.registry;
        if (!registry) return [];
        const providers = registry.getProviders?.();
        const provider = providers?.get("ogs-puzzle");
        if (!provider || typeof (provider as any).fetchPuzzleList !== "function") return [];
        const items = await (provider as any).fetchPuzzleList(count, kw || undefined);
        return items.map((item: any) => ({
          source: "ogs-puzzle",
          title: item.title,
          subtitle: item.subtitle,
          date: item.date,
          url: item.url,
        }));
      } else if (source === "yike-live") {
        const games = await this.yikeLive.fetchLiveGames(count, keyword);
        return games;
      } else if (source === "ogs-live") {
        const games = await this.ogsLive.fetchLiveGames(count, keyword);
        return games;
      } else if (source === "katago") {
        const foxwq = this.gameService as any;
        const registry = foxwq?.registry;
        if (!registry) return [];
        const providers = registry.getProviders?.();
        const katagoGameProvider = providers?.get("katago");
        if (!katagoGameProvider || typeof (katagoGameProvider as any).getGamesByDate !== "function") return [];
        const archiveProvider = registry.getKatagoProvider?.();
        if (!archiveProvider) return [];

        // 获取日期列表，逐日展开棋谱
        const dates = await archiveProvider.listArchiveDates();
        const results: Array<{ source: string; title: string; subtitle: string; date: string; url: string; externalUrl?: string }> = [];

        for (const entry of dates) {
          if (results.length >= count) break;
          try {
            const games = await (katagoGameProvider as any).getGamesByDate(entry.date);
            for (let i = 0; i < games.length; i++) {
              if (results.length >= count) break;
            const hash = (games[i].filename || '').replace(/^.*\//, '').replace(/\.sgf$/i, '');
              results.push({
                source: "katago",
                title: "#" + (i + 1),
                subtitle: hash,
                date: entry.date,
                url: "katago://date/" + entry.date + "/" + i,
                // 直接链接当天的 KataGo 归档压缩包下载地址
                externalUrl: entry.url,
              });
            }
          } catch (e) {
            console.error("[FetcherApp] katago fetchGamesByDate failed for " + entry.date, e);
          }
        }
        return results;
      } else if (source === 'lib-life-death' || source === 'lib-ai-review') {
        // 内置棋谱库
        const category = source === 'lib-life-death' ? 'life-and-death' : 'ai-review';
        const gs = this.gameService as any;
        const registry = gs?.registry;
        if (!registry) return [];
        const libProvider = registry.getLibraryProvider?.();
        if (!libProvider) return [];
        // 内置题库返回全量，不做截断：
        // 列表走 meta 索引（71KB / ~100ms），返回 4 万条本身很便宜；
        // UI 侧按 displayed 分页渲染，一次只画 10 条。
        // 早期曾为规避 sessionStorage 配额而截断到 100 条，导致题库显示不全；
        // 真正的配额问题是「缓存 4 万条 items」，已改为不缓存 items（见 FetcherPage），
        // 故此处恢复全量。
        const items = await libProvider.listGameItems(category, undefined, kw || undefined);
        return items.map((item: any) => ({
          source,
          title: item.title,
          subtitle: item.subtitle,
          date: item.date,
          url: item.url,
        }));
      }
      return [];
    } catch (error) {
      console.error('[FetcherApp] fetchLatestGames failed:', error);
      return [];
    }
  }

  private transformResult(r: GameServiceResult): FetcherResult {
    // 用 domain SGF parser 解析主分支手数，覆盖 provider 可能不准确的手数
    let mainMoves = r.metadata?.movesCount ?? 0;
    if (r.sgfContent) {
      try {
        const parsed = parseSGF(r.sgfContent);
        if (parsed.moves.length > 0) mainMoves = parsed.moves.length;
      } catch { /* ignore parse error, fallback to provider value */ }
    }
    const result: FetcherResult = {
      success: r.success, archiveId: r.archiveId, source: r.source, url: r.url,
      metadata: {
        black: r.metadata?.blackName ?? '',
        white: r.metadata?.whiteName ?? '',
        date: r.metadata?.date ?? '',
        movesCount: mainMoves,
      },
      fromCache: r.fromCache,
    };
    if (r.archiveId !== undefined) result.archiveId = r.archiveId;
    if (r.error !== undefined) result.error = r.error;
    if (r.metadata?.isLive !== undefined) result.metadata.isLive = r.metadata.isLive;
    if (r.metadata?.isEnded !== undefined) result.metadata.isEnded = r.metadata.isEnded;
    if (r.metadata?.result !== undefined) result.metadata.result = r.metadata.result;
    // 最终保障：如果棋局已结束（有结果），不应标记为直播
    if (result.metadata.isEnded && result.metadata.isLive) {
      result.metadata.isLive = false;
    }
    return result;
  }
  private extractBookmarkData(result: FetcherResult): Record<string, unknown> {
    return {
      archiveId: result.archiveId,
      url: result.url,  // 存储原始 URL
      source: result.source,
      black: result.metadata.black,
      white: result.metadata.white,
      result: result.metadata.result,
      date: result.metadata.date,
      movesCount: result.metadata.movesCount,
    };
  }
  private toBookmark(item: IFavoriteItem): FetcherBookmark {
    // fetchedAt：收藏（抓取）时间，必定存在；用于列表日期展示，避免显示棋谱实际时间或"未知"
    const fetchedAt = item.createdAt;
    const bookmark: FetcherBookmark = {
      id: item.id,
      url: (item.data?.['url'] as string) ?? '',  // URL 从 data 中读取
      archiveId: (item.data?.['archiveId'] as string) ?? '',
      source: (item.data?.['source'] as string) ?? 'unknown',
      black: (item.data?.['black'] as string) ?? '',
      white: (item.data?.['white'] as string) ?? '',
      date: String(fetchedAt),  // 统一用抓取时间（收藏时间），始终有值
      movesCount: (item.data?.['movesCount'] as number) ?? 0,
      updatedAt: item.createdAt,
    };
    const result = item.data?.['result'];
    if (result !== undefined) bookmark.result = result as string;
    // 外部查看链接：用于收藏列表三点菜单的"查看链接"
    bookmark.viewUrl = this.toBookmarkViewUrl(bookmark);
    return bookmark;
  }

  /**
   * 根据收藏来源计算外部查看链接
   * 与"最新"标签页保持一致：KataGo 指向归档压缩包，
   * 其余来源若有 http(s) 可打开链接则直接使用，否则留空（菜单不显示"查看链接"）。
   */
  private toBookmarkViewUrl(b: FetcherBookmark): string {
    const m = b.url.match(/^katago:\/\/date\/(\d{4}-\d{2}-\d{2})/);
    if (b.source === 'katago' && m) {
      return 'https://katagoarchive.org/kata1/ratinggames/' + m[1] + 'rating.tar.bz2';
    }
    if (/^https?:\/\//i.test(b.url)) return b.url;
    return '';
  }
  
  /**
   * 计算 URL 的哈希值（DJB2 算法）
   */
  private hashUrl(url: string): string {
    let hash = 5381;
    for (let i = 0; i < url.length; i++) {
      hash = ((hash << 5) + hash) + url.charCodeAt(i);
    }
    return Math.abs(hash).toString(36);
  }
}