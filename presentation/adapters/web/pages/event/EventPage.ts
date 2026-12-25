/**
 * 云比赛首页控制器
 * @module presentation/pages/event/EventPage
 */
import type { IPage, PageParams, IAdapterFactory } from '../../../../core/interfaces';
import type { EventQuerier, EventHistoryEntry } from '../../../../../application/event';
import type { IEventFormatter } from './IEventFormatter';
import type { RecentEntry } from './EventRenderer';
import type { PdfMatch } from '../../../../../services/pdf/types';
import type { IKeyValueStorageAdapter } from '../../../../../infrastructure/storage/interfaces/IKeyValueStorage';
import { EventRenderer } from './EventRenderer';
import { PdfMatchParser } from '../../../../../services/pdf/PdfMatchParser';
import { PdfEventService } from '../../../../../services/event/PdfEventService';
import { SessionStorageAdapter } from '../../../../../infrastructure/storage/adapters/web/SessionStorageAdapter';
import { buildPdfScores, recalcWinLoss } from '../../../../../services/event/WinLoss';
import { validateEventDraft, type EventDraft } from '../../../../../services/event/EventDraft';
import { getKvKit } from '../../../../../application/skill/kv/KvKit';

type EventTab = 'query' | 'import' | 'recent';

const STORAGE_KEY_AREA = 'lastArea';

export interface EventPageConfig {
  eventQuerier: EventQuerier;
  storage: IKeyValueStorageAdapter;
  adapterFactory: IAdapterFactory;
  formatter: IEventFormatter;
  onNavigate?: (page: string, params?: Record<string, string>) => void;
}

export class EventPage implements IPage {
  readonly title = '云比赛';
  private eventQuerier: EventQuerier;
  private storage: IKeyValueStorageAdapter;
  private onNavigate?: ((page: string, params?: Record<string, string>) => void) | undefined;
  private area: string = '';
  private month: number = 1;
  private keyword: string = '';
  private initialized = false;
  private currentTab: EventTab = 'query';
  private renderer: EventRenderer;
  private readonly kvKit = getKvKit();
  private pendingDraftKey: string | undefined;
  private draft: EventDraft | undefined;
  private draftImporting = false;

  // PDF 导入
  private pdfParser = new PdfMatchParser();
  private pdfService = new PdfEventService();
  private readonly sessionStore = new SessionStorageAdapter('weiqi-bot');

  constructor(config: EventPageConfig) {
    this.eventQuerier = config.eventQuerier;
    this.storage = config.storage;
    this.onNavigate = config.onNavigate;
    this.renderer = new EventRenderer(
      {
        onQuery: (area, month, keyword) => this.queryEvents(area, month, keyword),
        onTabChange: (tab) => this.switchTab(tab as EventTab),
        onClearHistory: () => this.clearHistory(),
        onViewHistory: (id) => this.viewHistory(id),
        onImportFiles: (files) => this.handleImportFiles(files),
        onConfirmDraft: () => { void this.confirmDraftImport(); },
      },
      config.adapterFactory,
      config.formatter,
    );
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    // 从 localStorage 读取上次选择的省份
    let lastArea: string | undefined;
    try {
      const saved = await this.storage.read<string>(STORAGE_KEY_AREA);
      if (saved) lastArea = saved;
    } catch { /* ignore */ }
    this.renderer.initialize(lastArea);
    this.renderer.bindActions();
    await this.pdfService.init();
    this.initialized = true;
    if (this.pendingDraftKey) await this.loadDraft(this.pendingDraftKey);

    // 暴露全局入口，供 Android 注入 JS 调用
    (window as any).handlePdfImport = (file: File) => {
      this.handleImportFiles([file]);
    };
  }

  handleParams(params: PageParams): void {
    if (params['draftKey']) {
      this.draft = undefined;
      this.pendingDraftKey = params['draftKey'];
      if (this.initialized) void this.loadDraft(params['draftKey']);
    }
    if (params['keyword']) {
      this.keyword = params['keyword'];
      this.renderer.input.setValue(params['keyword']);
    }
    if (params['area']) {
      this.area = params['area'];
      this.renderer.setArea(params['area']);
    }
    if (params['month']) {
      const m = parseInt(params['month'], 10);
      if (!isNaN(m)) {
        this.month = m;
        this.renderer.setMonth(m);
      }
    }
  }

  /** 从统一 KV handoffs 域读取模型整理的草稿；URL 只携带不透明引用。 */
  private async loadDraft(draftKey: string): Promise<void> {
    try {
      let raw = await this.kvKit.service.readRaw('handoffs', draftKey);
      // 小程序桥接层在 handoffs 持久化失败时，会把同一份交接数据暂存到
      // sessionStorage；整页导航仍在同一标签页内，因此这里需要读取对应回退值。
      if (raw === null) {
        const storageKey = `weiqi-bot-miniapp-handoff:${draftKey}`;
        try {
          const fallback = window.sessionStorage.getItem(storageKey);
          if (fallback !== null) {
            raw = JSON.parse(fallback) as unknown;
            window.sessionStorage.removeItem(storageKey);
          }
        } catch {
          // 回退值不存在、不可访问或 JSON 损坏时，继续按草稿缺失处理。
        }
      }
      if (raw === null) {
        this.renderer.toast.error('赛事草稿不存在或已过期，请回到聊天重新生成');
        return;
      }
      const checked = validateEventDraft(raw);
      if (!checked.ok) {
        this.renderer.toast.error(`赛事草稿数据无效：${checked.errors.join('；')}`);
        return;
      }
      this.draft = checked.draft;
      this.renderer.renderDraftPreview(checked.draft);
    } catch (error) {
      this.renderer.toast.error(`读取赛事草稿失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** 用户确认后才写入赛事库；整场导入会替换目标分组的全部轮次。 */
  private async confirmDraftImport(): Promise<void> {
    const draft = this.draft;
    if (!draft || this.draftImporting) return;
    this.draftImporting = true;
    try {
      const existing = await this.pdfService.findEvent(draft.title);
      const group = existing?.groups.find((item) => item.name === draft.groupName);
      const playerIds = new Map<string, number>();
      let nextId = 1;
      for (const round of group?.rounds ?? []) {
        for (const match of round.matches) {
          if (match.p1Name && match.p1Id > 0 && !playerIds.has(match.p1Name)) {
            playerIds.set(match.p1Name, match.p1Id);
            nextId = Math.max(nextId, match.p1Id + 1);
          }
          if (match.p2Name && match.p2Id > 0 && !playerIds.has(match.p2Name)) {
            playerIds.set(match.p2Name, match.p2Id);
            nextId = Math.max(nextId, match.p2Id + 1);
          }
        }
      }
      const idFor = (name: string): number => {
        if (!name) return 0;
        const known = playerIds.get(name);
        if (known !== undefined) return known;
        const id = nextId++;
        playerIds.set(name, id);
        return id;
      };

      if (draft.rounds?.length) {
        const rounds = draft.rounds.map((round) => ({
          ...round,
          matches: round.matches.map((match) => ({
            ...match,
            p1Id: idFor(match.p1Name),
            p2Id: idFor(match.p2Name),
          })),
        }));
        await this.pdfService.importRounds(draft.title, draft.groupName, rounds, 'draft');
      } else {
        const matches = draft.matches.map((match) => ({
          ...match,
          p1Id: idFor(match.p1Name),
          p2Id: idFor(match.p2Name),
        }));
        await this.pdfService.importRound(
          draft.title, draft.groupName, draft.round, matches, draft.pdfScores, 'draft',
        );
      }

      const event = await this.pdfService.findEvent(draft.title);
      const importedGroup = event?.groups.find((item) => item.name === draft.groupName);
      if (event && importedGroup) {
        recalcWinLoss(importedGroup);
        await this.pdfService.saveEvent(event);
      }
      const roundCount = draft.rounds?.length ?? 1;
      const matchCount = draft.rounds
        ? draft.rounds.reduce((sum, round) => sum + round.matches.length, 0)
        : draft.matches.length;
      this.renderer.toast.success(
        `${draft.title} / ${draft.groupName} / 已导入全部 ${roundCount} 轮、${matchCount} 场对阵`,
      );
      await this.switchTab('recent');
    } catch (error) {
      this.renderer.toast.error(`导入失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.draftImporting = false;
    }
  }

  async switchTab(tabName: EventTab): Promise<void> {
    this.currentTab = tabName;
    this.renderer.showTab(tabName);
    if (tabName === 'recent') await this.loadRecent();
  }

  /** 加载最近列表：云比赛 + PDF导入 合并 */
  private async loadRecent(): Promise<void> {
    const entries: RecentEntry[] = [];

    // 云比赛历史
    try {
      const history = await this.eventQuerier.queryHistory({ limit: 20 }) ?? [];
      for (const h of history) {
        entries.push({
          id: h.id,
          title: h.title,
          source: 'cloud',
          visitedAt: h.visitedAt,
          eventId: h.eventId,
        });
      }
    } catch { /* ignore */ }

    // PDF导入历史
    try {
      const pdfEvents = await this.pdfService.listEvents();
      for (const e of pdfEvents) {
        const totalRounds = e.groups.reduce((s, g) => s + g.rounds.length, 0);
        entries.push({
          id: `pdf:${e.id}`,
          title: e.title,
          source: 'pdf',
          visitedAt: e.updatedAt,
          groupCount: e.groups.length,
          roundCount: totalRounds,
        });
      }
    } catch { /* ignore */ }

    // 按时间倒序
    entries.sort((a, b) => b.visitedAt - a.visitedAt);
    this.renderer.renderRecent(entries);
  }

  async clearHistory(): Promise<void> {
    await this.eventQuerier.clearHistory();
    await this.pdfService.clearAll();
    this.renderer.renderRecent([]);
    this.renderer.toast.success('历史记录已清除');
  }

  private async viewHistory(id: string): Promise<void> {
    // PDF 导入条目
    if (id.startsWith('pdf:')) {
      const eventId = id.slice(4);
      const event = await this.pdfService.getEvent(eventId);
      if (event && event.groups.length > 0) {
        await this.sessionStore.initialize();
        await this.sessionStore.write('pdf-event-detail', {
          eventId: event.id,
          groupId: event.groups[0]!.id,
        });
        if (this.onNavigate) {
          this.onNavigate('event/detail', { source: 'pdf', title: event.title });
        }
      }
      return;
    }

    // 云比赛条目
    try {
      const history = await this.eventQuerier.queryHistory({ limit: 20 }) ?? [];
      const entry = history.find(h => h.id === id);
      if (entry && this.onNavigate) {
        this.onNavigate('event/detail', {
          eventId: String(entry.eventId),
          title: entry.title,
        });
      }
    } catch { /* ignore */ }
  }

  private async queryEvents(area: string, month: number, keyword: string): Promise<void> {
    this.area = area;
    this.month = month;
    // 记住选择的省份
    try {
      if (area) {
        await this.storage.write(STORAGE_KEY_AREA, area);
      } else {
        await this.storage.delete(STORAGE_KEY_AREA);
      }
    } catch { /* ignore */ }

    // 查询页只负责收集条件并跳转，不发任何赛事请求。
    // 实际数据由 events.html 的列表页串行拉取一次；若这里也拉，查询页与列表页
    // 会各拉一遍全量（用户实测出现两次 39 页进度条），串行下等于白等一倍时间。
    console.info('查询比赛（跳转列表页）', { area, month, keyword });
    if (this.onNavigate) {
      this.onNavigate('event/list', { area, month: String(month), keyword });
    }
  }

  // ===== PDF 导入逻辑 =====

  private async handleImportFiles(files: File[]): Promise<void> {
    if (files.length === 1) {
      await this.handleImportFile(files[0]!);
      return;
    }

    const total = files.length;
    let success = 0, failed = 0;

    for (let i = 0; i < total; i++) {
      this.renderer.renderImportProgress(i, total, files[i]!.name);
      try {
        await this.handleImportFile(files[i]!, true);
        success++;
      } catch (e) {
        failed++;
        console.warn('导入失败', files[i]!.name, e as Error);
      }
    }

    this.renderer.renderImportDone(success, failed, total);
    this.switchTab('recent');
  }

  private async handleImportFile(file: File, silent: boolean = false): Promise<void> {
    try {
      if (!silent) this.renderer.toast.show('正在解析对阵表...');

      const arrayBuffer = await file.arrayBuffer();
      const result = await this.pdfParser.parse(arrayBuffer);

      if (result.matches.length === 0) {
        this.renderer.toast.error('未从 PDF 中提取到对阵数据');
        return;
      }

      const title = result.title || this.extractTitleFromFilename(file.name);
      const groupName = result.groupName || '默认组';
      const round = this.inferRound(result) ?? await this.guessNextRound(title, groupName);

      const pdfScores = buildPdfScores(result.matches);
      const playerIdMap = await this.buildPlayerIdMap(title, groupName);

      const matches = result.matches.map((m, idx) => ({
        bout: round,
        table: m.table ?? idx + 1,
        p1Id: playerIdMap.get(m.blackName) ?? m.blackNo ?? 0,
        p1Name: m.blackName,
        p1Score: m.blackScore,
        p2Id: m.whiteName ? (playerIdMap.get(m.whiteName) ?? m.whiteNo ?? 0) : 0,
        p2Name: m.whiteName,
        p2Score: m.whiteScore,
      }));

      await this.pdfService.importRound(title, groupName, round, matches, pdfScores);

      const event = await this.pdfService.findEvent(title);
      if (event) {
        const group = event.groups.find(g => g.name === groupName);
        if (group) {
          recalcWinLoss(group);
          await this.pdfService.saveEvent(event);
        }
      }

      if (!silent) {
        this.renderer.toast.success(`${title} / ${groupName} / 第${round}轮 / ${matches.length}场对阵`);
        this.switchTab('recent');
      }
    } catch (e) {
      console.error('PDF 解析失败', e as Error);
      this.renderer.toast.error('PDF 解析失败: ' + (e as Error).message);
    }
  }

  private async buildPlayerIdMap(title: string, groupName: string): Promise<Map<string, number>> {
    const idMap = new Map<string, number>();
    const event = await this.pdfService.findEvent(title);
    if (!event) return idMap;
    const group = event.groups.find(g => g.name === groupName);
    if (!group) return idMap;
    for (const r of group.rounds) {
      for (const m of r.matches) {
        if (m.p1Name && m.p1Id && !idMap.has(m.p1Name)) idMap.set(m.p1Name, m.p1Id);
        if (m.p2Name && m.p2Id && !idMap.has(m.p2Name)) idMap.set(m.p2Name, m.p2Id);
      }
    }
    let fakeId = -1;
    for (const r of group.rounds) {
      for (const m of r.matches) {
        for (const name of [m.p1Name, m.p2Name]) {
          if (name && !idMap.has(name)) {
            idMap.set(name, fakeId--);
          }
        }
      }
    }
    return idMap;
  }

  private extractTitleFromFilename(filename: string): string {
    return filename
      .replace(/\.pdf$/i, '')
      .replace(/[第]\d+轮.*/, '')
      .replace(/对阵表|编排表|比赛表/g, '')
      .trim() || '未命名比赛';
  }

  private inferRound(result: { roundLabel?: string }): number | null {
    if (result.roundLabel) {
      const m = result.roundLabel.match(/(\d+)/);
      if (m) return +m[1]!;
    }
    return null;
  }

  private async guessNextRound(title: string, groupName: string): Promise<number> {
    const event = await this.pdfService.findEvent(title);
    if (!event) return 1;
    const group = event.groups.find(g => g.name === groupName);
    if (!group || group.rounds.length === 0) return 1;
    return Math.max(...group.rounds.map(r => r.round)) + 1;
  }

  render(): void { this.renderer.render(); }

  async triggerQuery(): Promise<void> {
    await this.queryEvents(this.area, this.month, this.keyword);
  }

  destroy(): void {
    this.renderer.destroy();
    this.initialized = false;
  }
}
