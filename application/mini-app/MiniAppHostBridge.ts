import type { IModelGateway, ModelMessage } from '../model/IModelGateway';
import type { KvKit } from '../skill/kv/KvKit';
import { fetchWebText, type WebFetchToolDeps } from '../chat/WebFetchTool';
import type { SkillDeps } from '../chat/ChatUseCase';
import type { OperatorRegistry } from '../plugin/OperatorRegistry';
import { buildChatToolKit } from '../chat/ChatToolKitBuilder';
import { buildChatHelpToolKit } from '../chat/ChatHelpToolKitBuilder';
import type { ToolKit } from '../chat/ToolLoop';
import { CONVERSATION_SYSTEM_PROMPT, isContextOverflowError } from '../chat/ConversationPrompt';
import { LLMExecutionRuntime, type LLMExecutionEvent } from '../llm/LLMExecutionRuntime';
import { getPromptText } from '../prompt/PromptManager';
import { MiniAppStore } from './MiniAppStore';
import { isPlmIndexWriteAlreadyApplied, parsePlmProblemPath } from './MiniAppPlmPath';
import type { MiniAppPuzzleService } from './MiniAppPuzzleService';
import type { GitHubToolKitProvider } from '../../infrastructure/github/GitHubToolKitProvider';
import type { MiniAppExplainerService } from './MiniAppExplainerService';
import { prepareLocalFiles } from '../chat/ChatInputPreparer';
import { attachmentsToModelParts } from '../chat/ChatAttachment';
import type { PdfPageSelection } from '../chat/PdfImageConverter';
import { exportSelectedPdfPages, type MiniAppPdfExportDeps } from './MiniAppPdfExport';
import type {
  MiniAppHostApi, MiniAppAudioApi, MiniAppP2PApi, MiniAppInputResult, MiniAppInputRequestOptions, MiniAppOutputRequest, MiniAppLLMEvent, MiniAppLLMOptions, MiniAppLLMRequest, MiniAppLLMResult,
} from './MiniAppTypes';

const EMPTY_TOOL_KIT: ToolKit = { tools: [], executors: {} };
const MAX_PROMPT_CHARS = 20_000;
const MAX_INPUT_BYTES = 1_000_000;

/** 小程序只提交业务任务；工具、上下文、输出与模型执行均由宿主统一管理。 */
export class MiniAppHostBridge {
  private readonly store: MiniAppStore;
  private readonly runtime: LLMExecutionRuntime;
  private readonly previousSkillIds = new Map<string, string[]>();

  constructor(
    private readonly gateway: IModelGateway,
    private readonly kv: KvKit,
    private readonly webTools: WebFetchToolDeps,
    private readonly skills?: SkillDeps,
    private readonly operatorRegistry?: OperatorRegistry,
    private readonly selectPdfPages?: PdfPageSelection,
    private readonly puzzleService?: MiniAppPuzzleService,
    private readonly githubToolKitProvider?: GitHubToolKitProvider,
    private readonly explainerService?: MiniAppExplainerService,
    private readonly pdfExportDeps?: MiniAppPdfExportDeps,
  ) {
    this.store = new MiniAppStore(kv.service);
    this.runtime = new LLMExecutionRuntime(gateway, kv.outputService);
  }

  async createHandoff(value: unknown): Promise<string> {
    try {
      return await this.kv.service.putMiniAppHandoff(value);
    } catch (error) {
      // localStorage 配额耗尽时，使用同一标签页导航期间仍可访问的 sessionStorage。
      const key = `miniapp.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 10)}`;
      const storageKey = `weiqi-bot-miniapp-handoff:${key}`;
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(value));
        return key;
      } catch {
        throw error;
      }
    }
  }

  createApi(
    appId: string,
    navigate?: (path: string, label?: string, query?: Record<string, string>, handoff?: unknown) => Promise<void>,
    requestInput?: (options?: MiniAppInputRequestOptions) => Promise<MiniAppInputResult | null>,
    requestOutput?: (request: MiniAppOutputRequest) => Promise<void>,
    audio?: MiniAppAudioApi,
    p2p?: MiniAppP2PApi,
    openExplainerModelDialog?: () => Promise<void>,
    pdfExportDeps?: MiniAppPdfExportDeps,
  ): MiniAppHostApi {
    const assertInstalled = async (): Promise<void> => {
      if (!await this.store.get(appId)) throw new Error('小程序不存在');
    };
    const executeGitHubRead = async (toolName: 'github_get' | 'github_list', args: Record<string, unknown>): Promise<unknown> => {
      await assertInstalled();
      const repository = appId === 'ai-say-problem' || appId === 'weiqi-plm'
        ? 'zhangbin2025/weiqi-plm' : undefined;
      if (!repository) throw new Error('当前小程序无权读取 GitHub 仓库');
      const toolkit = await this.githubToolKitProvider?.getToolKitIfEnabled();
      if (!toolkit) throw new Error('请先启用 GitHub 插件并配置凭证');
      const executor = toolkit.executors[toolName];
      if (!executor) throw new Error('GitHub 读取工具不可用：' + toolName);
      const outcome = await executor(JSON.stringify({ ...args, repository }));
      if (!outcome.ok) throw new Error(outcome.observation || 'GitHub 读取失败');
      try { return JSON.parse(outcome.observation) as unknown; }
      catch { throw new Error('GitHub 返回的数据格式无效'); }
    };
    return {
      input: {
        request: async (options) => {
          await assertInstalled();
          if (!requestInput) throw new Error('宿主未提供资源输入能力');
          return requestInput(options);
        },
      },
      pdf: {
        exportPages: async (file, options) => {
          await assertInstalled();
          const deps = pdfExportDeps ?? this.pdfExportDeps;
          if (!deps) throw new Error('宿主未提供 PDF 导出能力');
          const source = file instanceof File
            ? file
            : new File([await file.arrayBuffer()], file.name, { type: file.type || 'application/pdf' });
          return exportSelectedPdfPages({ file: source, ...options }, deps);
        },
      },
      output: {
        show: async (request) => {
          await assertInstalled();
          if (!requestOutput) throw new Error('宿主未提供 Markdown 输出能力');
          if (!request || typeof request.markdown !== 'string' || request.markdown.length > 200_000
            || (request.title !== undefined && (typeof request.title !== 'string' || request.title.length > 200))
            || (request.subtitle !== undefined && (typeof request.subtitle !== 'string' || request.subtitle.length > 500))) {
            throw new Error('Markdown 输出内容无效或过长');
          }
          if (request.chatHandoff !== undefined) {
            let handoffText = '';
            try { handoffText = JSON.stringify(request.chatHandoff) ?? ''; }
            catch { throw new Error('聊天交接资料必须是可序列化数据'); }
            if (!handoffText || handoffText.length > 200_000) throw new Error('聊天交接资料无效或过长');
          }
          await requestOutput(request);
        },
      },
      p2p: {
        getRoomState: async (roomId) => { await assertInstalled(); if (!p2p) throw new Error('宿主未提供 P2P 能力'); return p2p.getRoomState(roomId); },
        putRoomState: async (roomId, expectedVersion, data) => { await assertInstalled(); if (!p2p) throw new Error('宿主未提供 P2P 能力'); return p2p.putRoomState(roomId, expectedVersion, data); },
        deleteRoomState: async (roomId, expectedVersion) => { await assertInstalled(); if (!p2p) throw new Error('宿主未提供 P2P 能力'); return p2p.deleteRoomState(roomId, expectedVersion); },
        create: async (roomId) => { await assertInstalled(); if (!p2p) throw new Error('宿主未提供 P2P 能力'); return p2p.create(roomId); },
        join: async (roomId, secret) => { await assertInstalled(); if (!p2p) throw new Error('宿主未提供 P2P 能力'); return p2p.join(roomId, secret); },
        sendMessage: async (sessionId, text) => { await assertInstalled(); if (!p2p) throw new Error('宿主未提供 P2P 能力'); return p2p.sendMessage(sessionId, text); },
        sendFile: async (sessionId, file, name) => { await assertInstalled(); if (!p2p) throw new Error('宿主未提供 P2P 能力'); return p2p.sendFile(sessionId, file, name); },
        sendAudio: async (sessionId, recordId) => { await assertInstalled(); if (!p2p) throw new Error('宿主未提供 P2P 能力'); return p2p.sendAudio(sessionId, recordId); },
        pauseFile: async (sessionId, transferId) => { await assertInstalled(); if (!p2p) throw new Error('宿主未提供 P2P 能力'); return p2p.pauseFile(sessionId, transferId); },
        resumeFile: async (sessionId, transferId) => { await assertInstalled(); if (!p2p) throw new Error('宿主未提供 P2P 能力'); return p2p.resumeFile(sessionId, transferId); },
        cancelFile: async (sessionId, transferId) => { await assertInstalled(); if (!p2p) throw new Error('宿主未提供 P2P 能力'); return p2p.cancelFile(sessionId, transferId); },
        download: async (fileId) => { await assertInstalled(); if (!p2p) throw new Error('宿主未提供 P2P 能力'); return p2p.download(fileId); },
        openFile: async (filename, mimeType) => { await assertInstalled(); if (!p2p) throw new Error('宿主未提供 P2P 能力'); return p2p.openFile(filename, mimeType); },
        disconnect: async (sessionId) => { await assertInstalled(); if (!p2p) throw new Error('宿主未提供 P2P 能力'); return p2p.disconnect(sessionId); },
        onEvent: (listener) => p2p?.onEvent(listener) ?? (() => {}),
      },
      audio: {
        record: {
          start: async () => { await assertInstalled(); if (!audio) throw new Error('宿主未提供录音能力'); return audio.record.start(); },
          stop: async () => { await assertInstalled(); if (!audio) throw new Error('宿主未提供录音能力'); return audio.record.stop(); },
          pause: async () => { await assertInstalled(); if (!audio) throw new Error('宿主未提供录音能力'); return audio.record.pause(); },
          resume: async () => { await assertInstalled(); if (!audio) throw new Error('宿主未提供录音能力'); return audio.record.resume(); },
          cancel: async () => { await assertInstalled(); if (!audio) throw new Error('宿主未提供录音能力'); return audio.record.cancel(); },
        },
        list: async () => { await assertInstalled(); if (!audio) throw new Error('宿主未提供录音能力'); return audio.list(); },
        delete: async (id) => { await assertInstalled(); if (!audio) throw new Error('宿主未提供录音能力'); return audio.delete(id); },
        rename: async (id, name) => { await assertInstalled(); if (!audio) throw new Error('宿主未提供录音能力'); return audio.rename(id, name); },
        download: async (id) => { await assertInstalled(); if (!audio) throw new Error('宿主未提供录音能力'); return audio.download(id); },
        exportRecording: async (id) => { await assertInstalled(); if (!audio) throw new Error('宿主未提供录音能力'); return audio.exportRecording(id); },
        exportBackup: async (content, filename) => { await assertInstalled(); if (!audio) throw new Error('宿主未提供文件导出能力'); return audio.exportBackup(content, filename); },
        importRecording: async (name, mimeType, data) => { await assertInstalled(); if (!audio) throw new Error('宿主未提供录音能力'); return audio.importRecording(name, mimeType, data); },
        open: async (id, filename) => { await assertInstalled(); if (!audio) throw new Error('宿主未提供音频文件能力'); return audio.open(id, filename); },
        play: async (id) => { await assertInstalled(); if (!audio) throw new Error('宿主未提供放音能力'); return audio.play(id); },
        pause: async () => { await assertInstalled(); if (!audio) throw new Error('宿主未提供放音能力'); return audio.pause(); },
        resume: async () => { await assertInstalled(); if (!audio) throw new Error('宿主未提供放音能力'); return audio.resume(); },
        stop: async () => { await assertInstalled(); if (!audio) throw new Error('宿主未提供放音能力'); return audio.stop(); },
      },
      llm: {
        execute: async (request, options) => {
          await assertInstalled();
          const settings: MiniAppLLMOptions = typeof options === 'function'
            ? { onEvent: options }
            : options ?? {};
          return this.executeLLM(appId, request, settings.onEvent, settings.signal);
        },
      },
      puzzle: {
        random: async (options) => {
          await assertInstalled();
          if (!this.puzzleService) throw new Error('宿主未提供围棋题库能力');
          return this.puzzleService.random(options);
        },
        render: async (position) => {
          await assertInstalled();
          if (!this.puzzleService) throw new Error('宿主未提供围棋棋盘渲染能力');
          return this.puzzleService.render(position);
        },
      },
      explainer: {
        status: async () => {
          await assertInstalled();
          if (appId !== 'ai-say-problem' || !this.explainerService) {
            return { available: false, error: '宿主未配置实验说题模型' };
          }
          return this.explainerService.status();
        },
        analyze: async (problem) => {
          await assertInstalled();
          if (appId !== 'ai-say-problem' || !this.explainerService) {
            throw new Error('宿主未配置实验说题模型');
          }
          return this.explainerService.analyze(problem);
        },
        openModelDialog: async () => {
          await assertInstalled();
          if (appId !== 'ai-say-problem' || !this.explainerService) {
            throw new Error('宿主未配置实验说题模型');
          }
          if (!openExplainerModelDialog) throw new Error('宿主未提供模型选择弹层');
          await openExplainerModelDialog();
        },
      },
      github: {
        status: async () => ({
          enabled: (appId === 'ai-say-problem' || appId === 'weiqi-plm')
            && Boolean(await this.githubToolKitProvider?.isConfiguredAndEnabled()),
        }),
        savePrediction: async (_record) => {
          await assertInstalled();
          throw new Error('旧说题训练反馈入口已停用；请使用 PLM 原创题目审核流程。');
        },
        saveFeedback: async (_record) => {
          await assertInstalled();
          throw new Error('旧说题训练反馈入口已停用；请使用 PLM 原创题目审核流程。');
        },
        readFile: async (path) => {
          if (appId === 'weiqi-plm' && !/^problems(?:\/index\.json|\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}(?:\/v[1-9][0-9]*\.json)?)?$/.test(path)) {
            throw new Error('weiqi-plm 小程序只能读取 problems 题目目录');
          }
          const result = await executeGitHubRead('github_get', { action: 'file', path, ref: 'main' });
          if (!result || typeof result !== 'object' || typeof (result as Record<string, unknown>)['content'] !== 'string') {
            throw new Error('GitHub 未返回文件内容：' + path);
          }
          return (result as Record<string, unknown>)['content'] as string;
        },
        listDirectory: async (path, page = 1) => {
          if (appId === 'weiqi-plm' && !/^problems(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,99})?$/.test(path)) {
            throw new Error('weiqi-plm 小程序只能列出 problems 题目目录');
          }
          const requestedPage = Number.isFinite(page) ? Math.floor(page) : 1;
          const safePage = Math.max(1, Math.min(1000, requestedPage));
          const result = await executeGitHubRead('github_list', { action: 'contents', path, ref: 'main', page: safePage, per_page: 100 });
          if (!Array.isArray(result)) throw new Error('GitHub 未返回目录列表：' + path);
          return result;
        },
        writeFile: async (path, content, sha) => this.writePlmProblemFile(appId, path, content, sha),
        listWorkflowRuns: async (perPage = 20) => {
          const result = await executeGitHubRead('github_list', { action: 'workflow_runs', page: 1, per_page: Math.max(1, Math.min(100, Math.floor(perPage))) });
          if (!result || typeof result !== 'object' || !Array.isArray((result as Record<string, unknown>)['workflow_runs'])) {
            throw new Error('GitHub 未返回 Actions 运行记录');
          }
          return result as { workflow_runs: Record<string, unknown>[] };
        },
      },
      get: async (key) => {
        await assertInstalled();
        return this.store.getData(appId, key);
      },
      set: async (key, value) => {
        await assertInstalled();
        await this.store.setData(appId, key, value);
      },
      fetch: async (url, headers) => {
        await assertInstalled();
        return fetchWebText(url, this.webTools, headers);
      },
      navigate: async (path, label, query, handoff) => {
        await assertInstalled();
        if (!navigate) throw new Error('宿主未提供导航能力');
        await navigate(path, label, query, handoff);
      },
    };
  }

  private async writePlmProblemFile(
    appId: string,
    path: string,
    content: string,
    sha?: string,
  ): Promise<{ path: string; commitSha?: string; contentSha256: string }> {
    if (appId !== 'weiqi-plm' || !await this.store.get(appId)) {
      throw new Error('当前小程序无权写入 PLM 题目库或小程序尚未安装');
    }
    const normalizedPath = typeof path === 'string' ? path.trim().replace(/^\\/+/, '') : '';
    if (normalizedPath === 'problems/index.json') {
      if (typeof content !== 'string' || new TextEncoder().encode(content).byteLength > 500_000) {
        throw new Error('PLM 索引必须是 500 KB 以内的 JSON 文本');
      }
      const provider = this.githubToolKitProvider;
      const kit = provider ? await provider.getToolKitIfEnabled() : undefined;
      const read = kit?.executors['github_get'];
      if (!read) throw new Error('GitHub 插件缺少题目读取能力');
      const currentResult = await read(JSON.stringify({
        action: 'file', repository: 'zhangbin2025/weiqi-plm', path: 'problems/index.json', ref: 'main',
      }));
      if (!currentResult.ok) throw new Error(currentResult.observation || '无法读取当前 PLM 索引');
      let currentResponse: unknown;
      try { currentResponse = JSON.parse(currentResult.observation); }
      catch { throw new Error('当前 PLM 索引响应格式无效'); }
      const currentContent = currentResponse && typeof currentResponse === 'object'
        ? (currentResponse as Record<string, unknown>)['content'] : undefined;
      if (typeof currentContent !== 'string'
        || !isPlmIndexWriteAlreadyApplied(content, currentContent)) {
        throw new Error('PLM 索引由宿主随题目导入自动追加；当前索引尚未包含本次内容，请刷新小程序后重试');
      }
      if (!globalThis.crypto?.subtle) throw new Error('当前环境不支持 PLM 索引 SHA-256 校验');
      const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
      const contentSha256 = [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('');
      return { path: 'problems/index.json', contentSha256 };
    }
    const parsedPath = parsePlmProblemPath(normalizedPath);
    if (!parsedPath) {
      throw new Error('题目路径无效：必须是 problems/{problemId}/v{revision}.json 或已完成导入的 problems/index.json；收到：' + JSON.stringify(path));
    }
    path = parsedPath.path;
    const problemId = parsedPath.problemId;
    const revisionText = String(parsedPath.revision);
    if (sha !== undefined && !/^[a-f0-9]{40}$/i.test(sha)) {
      throw new Error('题目审核提供的文件 SHA 格式无效');
    }
    if (typeof content !== 'string' || new TextEncoder().encode(content).byteLength > 500_000) {
      throw new Error('题目记录必须是 500 KB 以内的 JSON 文本');
    }
    let record: unknown;
    try { record = JSON.parse(content); } catch { throw new Error('题目记录不是有效 JSON'); }
    if (!record || typeof record !== 'object' || Array.isArray(record)
      || (record as Record<string, unknown>)['problemId'] !== problemId
      || (record as Record<string, unknown>)['revision'] !== Number(revisionText)) {
      throw new Error('题目记录 ID 或版本与 GitHub 路径不一致');
    }

    if (!sha) {
      const current = record as Record<string, unknown>;
      const source = current['source'] as Record<string, unknown> | undefined;
      const validation = current['validation'] as Record<string, unknown> | undefined;
      const teacherReview = current['teacherReview'] as Record<string, unknown> | undefined;
      if (revisionText !== '1' || !problemId.startsWith('plm-wqbot-')
        || source?.['provider'] !== 'weiqi-bot-builtin-library'
        || validation?.['status'] !== 'pending' || teacherReview?.['status'] !== 'pending') {
        throw new Error('新收录题目必须是围棋助手来源、v1、待验证且待教师审核的候选题');
      }
      const provider = this.githubToolKitProvider;
      const kit = provider ? await provider.getToolKitIfEnabled() : undefined;
      if (!kit) throw new Error('GitHub 插件未启用或尚未配置凭据');
      const read = kit.executors['github_get'];
      const write = kit.executors['github_write'];
      if (!read || !write) throw new Error('GitHub 插件缺少题目读写能力');
      const repository = 'zhangbin2025/weiqi-plm';
      const indexPath = 'problems/index.json';
      const indexResult = await read(JSON.stringify({ action: 'file', repository, path: indexPath, ref: 'main' }));
      if (!indexResult.ok) throw new Error(indexResult.observation || '无法读取 PLM 题库索引');
      let indexResponse: unknown;
      try { indexResponse = JSON.parse(indexResult.observation); }
      catch { throw new Error('PLM 题库索引格式无效'); }
      if (!indexResponse || typeof indexResponse !== 'object'
        || typeof (indexResponse as Record<string, unknown>)['sha'] !== 'string'
        || typeof (indexResponse as Record<string, unknown>)['content'] !== 'string') {
        throw new Error('GitHub 未返回可验证的 PLM 题库索引');
      }
      let index: unknown;
      try { index = JSON.parse((indexResponse as Record<string, unknown>)['content'] as string); }
      catch { throw new Error('PLM 题库索引不是有效 JSON'); }
      if (!index || typeof index !== 'object' || !Array.isArray((index as Record<string, unknown>)['problems'])) {
        throw new Error('PLM 题库索引结构无效');
      }
      const entries = (index as Record<string, unknown>)['problems'] as Record<string, unknown>[];
      const indexedEntry = entries.find((entry) => entry['problemId'] === problemId);
      if (indexedEntry) {
        if (indexedEntry['path'] !== path) throw new Error('同一来源题目已存在，但索引路径不一致，拒绝覆盖');
        const indexedFile = await read(JSON.stringify({ action: 'file', repository, path, ref: 'main' }));
        if (!indexedFile.ok) throw new Error('题目已在索引中，但无法读取候选文件：' + (indexedFile.observation || ''));
        let indexedRecord: unknown;
        try { indexedRecord = JSON.parse(indexedFile.observation); }
        catch { throw new Error('已收录的候选题文件不是有效 JSON，拒绝重复写入'); }
        if (!indexedRecord || typeof indexedRecord !== 'object'
          || (indexedRecord as Record<string, unknown>)['content'] !== content) {
          throw new Error('该来源题目已收录，但内容不一致，拒绝覆盖');
        }
        if (!globalThis.crypto?.subtle) throw new Error('当前环境不支持题目记录 SHA-256 校验');
        const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
        const contentSha256 = [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('');
        return { path, contentSha256 };
      }
      const existing = await read(JSON.stringify({ action: 'file', repository, path, ref: 'main' }));
      if (existing.ok) {
        let existingFile: unknown;
        try { existingFile = JSON.parse(existing.observation); }
        catch { throw new Error('已存在的候选题文件格式无效，拒绝覆盖'); }
        if (!existingFile || typeof existingFile !== 'object'
          || (existingFile as Record<string, unknown>)['content'] !== content) {
          throw new Error('题目文件已存在且内容不同，拒绝覆盖');
        }
        // 上次创建题目文件后若索引追加失败，允许用完全相同的内容重试补齐索引。
      } else {
        const created = await write(JSON.stringify({
          action: 'create', repository, branch: 'main', path, content,
          message: `import: add weiqi-bot puzzle ${problemId}`,
        }));
        if (!created.ok) throw new Error(created.observation || '创建候选题文件失败');
      }
      entries.push({
        problemId: problemId, revision: 1, path,
        humanReviewDecision: 'pending',
        sourceReference: String(source?.['reference'] ?? ''),
      });
      (index as Record<string, unknown>)['updatedAt'] = new Date().toISOString();
      const indexed = await write(JSON.stringify({
        action: 'update', repository, branch: 'main', path: indexPath,
        content: JSON.stringify(index, null, 2) + '\n',
        sha: (indexResponse as Record<string, unknown>)['sha'],
        message: `import: append ${problemId} to PLM index`,
      }));
      if (!indexed.ok) throw new Error('题目文件已创建，但索引追加失败：' + (indexed.observation || '请重试修复索引'));
      if (!globalThis.crypto?.subtle) throw new Error('当前环境不支持题目记录 SHA-256 校验');
      const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
      const contentSha256 = [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('');
      return { path, contentSha256 };
    }
    const provider = this.githubToolKitProvider;
    const kit = provider ? await provider.getToolKitIfEnabled() : undefined;
    if (!kit) throw new Error('GitHub 插件未启用或尚未配置凭据');
    const read = kit.executors['github_get'];
    if (!read) throw new Error('GitHub 插件缺少题目读取能力');
    const repository = 'zhangbin2025/weiqi-plm';
    const existingResult = await read(JSON.stringify({ action: 'file', repository, path, ref: 'main' }));
    if (!existingResult.ok) throw new Error(existingResult.observation || '无法读取待审核题目的当前版本');
    let existing: unknown;
    try { existing = JSON.parse(existingResult.observation); }
    catch { throw new Error('GitHub 当前题目记录格式无效'); }
    if (!existing || typeof existing !== 'object'
      || typeof (existing as Record<string, unknown>)['sha'] !== 'string'
      || typeof (existing as Record<string, unknown>)['content'] !== 'string') {
      throw new Error('无法读取可验证的题目当前版本');
    }
    const existingSha = (existing as Record<string, unknown>)['sha'] as string;
    const staleSha = existingSha !== sha;

    let previous: unknown;
    try { previous = JSON.parse((existing as Record<string, unknown>)['content'] as string); }
    catch { throw new Error('GitHub 当前题目记录不是有效 JSON'); }
    if (!previous || typeof previous !== 'object' || Array.isArray(previous)) {
      throw new Error('GitHub 当前题目记录结构无效');
    }
    const currentRecord = record as Record<string, unknown>;
    const previousRecord = previous as Record<string, unknown>;
    const withoutReview = (value: Record<string, unknown>): string => {
      const copy = { ...value };
      delete copy['humanReview'];
      return JSON.stringify(copy);
    };
    if (withoutReview(currentRecord) !== withoutReview(previousRecord)) {
      throw new Error('审核操作只能追加审核事件，不能修改题目、答案、棋谱或教师审核内容');
    }

    const previousEvents = (previousRecord['humanReview'] as Record<string, unknown> | undefined)?.['events'];
    const currentEvents = (currentRecord['humanReview'] as Record<string, unknown> | undefined)?.['events'];
    if (!Array.isArray(previousEvents) || !Array.isArray(currentEvents)
      || currentEvents.length !== previousEvents.length + 1
      || JSON.stringify(currentEvents.slice(0, -1)) !== JSON.stringify(previousEvents)) {
      throw new Error('审核记录必须只追加一条新事件，不得覆盖或删除历史决定');
    }
    const event = currentEvents[currentEvents.length - 1];
    if (!event || typeof event !== 'object'
      || !['retained', 'discarded'].includes(String((event as Record<string, unknown>)['decision']))
      || typeof (event as Record<string, unknown>)['decidedAt'] !== 'string'
      || !Number.isFinite(Date.parse((event as Record<string, unknown>)['decidedAt'] as string))) {
      throw new Error('审核事件内容无效');
    }
    const previousEvent = previousEvents[previousEvents.length - 1] as Record<string, unknown> | undefined;
    if (previousEvent && Date.parse((event as Record<string, unknown>)['decidedAt'] as string)
      < Date.parse(String(previousEvent['decidedAt']))) {
      throw new Error('审核事件时间不能早于历史审核记录');
    }
    if ((event as Record<string, unknown>)['decision'] === 'retained') {
      const validation = currentRecord['validation'] as Record<string, unknown> | undefined;
      const teacherReview = currentRecord['teacherReview'] as Record<string, unknown> | undefined;
      if (validation?.['status'] !== 'passed' || teacherReview?.['status'] !== 'approved') {
        throw new Error('规则验证和教师审核通过后才能保留题目');
      }
    }

    if (previousEvents.length > 1) throw new Error('该题目已有多条审核记录，请检查审核历史。');

    const indexPath = 'problems/index.json';
    const indexResult = await read(JSON.stringify({ action: 'file', repository, path: indexPath, ref: 'main' }));
    if (!indexResult.ok) throw new Error(indexResult.observation || '无法读取题目审核索引');
    let indexResponse: unknown;
    try { indexResponse = JSON.parse(indexResult.observation); }
    catch { throw new Error('题目审核索引格式无效'); }
    if (!indexResponse || typeof indexResponse !== 'object'
      || typeof (indexResponse as Record<string, unknown>)['sha'] !== 'string'
      || typeof (indexResponse as Record<string, unknown>)['content'] !== 'string') {
      throw new Error('GitHub 未返回可验证的题目审核索引');
    }
    let index: unknown;
    try { index = JSON.parse((indexResponse as Record<string, unknown>)['content'] as string); }
    catch { throw new Error('题目审核索引不是有效 JSON'); }
    if (!index || typeof index !== 'object' || !Array.isArray((index as Record<string, unknown>)['problems'])) {
      throw new Error('题目审核索引结构无效');
    }
    const indexEntry = ((index as Record<string, unknown>)['problems'] as Record<string, unknown>[])
      .find((entry) => entry && entry['path'] === path);
    if (!indexEntry) throw new Error('题目不在审核索引中，请检查 problems/index.json');

    const write = kit.executors['github_write'];
    if (!write) throw new Error('GitHub 插件缺少文件写入能力');

    // 题目文件已写入、索引写入失败时，允许同一审核决定安全地补齐索引。
    if (previousEvents.length === 1) {
      const prior = previousEvents[0] as Record<string, unknown>;
      if (!staleSha || currentEvents.length !== 2
        || JSON.stringify(currentEvents[0]) !== JSON.stringify(prior)
        || (event as Record<string, unknown>)['decision'] !== prior['decision']) {
        throw new Error('该题目已有审核记录；仅允许重试相同决定以修复审核索引。');
      }
      if (indexEntry['humanReviewDecision'] != null || indexEntry['sha'] !== sha) {
        throw new Error('审核索引已发生变化，请刷新审核队列后检查该题目状态。');
      }
      indexEntry['sha'] = existingSha;
      indexEntry['humanReviewDecision'] = prior['decision'];
      (index as Record<string, unknown>)['updatedAt'] = new Date().toISOString();
      const repairWrite = await write(JSON.stringify({
        action: 'update',
        repository,
        branch: 'main',
        path: indexPath,
        content: JSON.stringify(index, null, 2) + '\n',
        sha: (indexResponse as Record<string, unknown>)['sha'],
        message: `review: repair index for ${problemId} v${revisionText}`,
      }));
      if (!repairWrite.ok) throw new Error('题目审核记录已存在，但索引修复失败：' + (repairWrite.observation || '请刷新后重试'));
      let repairResponse: unknown;
      try { repairResponse = JSON.parse(repairWrite.observation); }
      catch { throw new Error('索引修复已提交，但未能解析提交结果'); }
      const repairCommit = repairResponse && typeof repairResponse === 'object'
        ? ((repairResponse as Record<string, unknown>)['commit'] as Record<string, unknown> | undefined)?.['sha'] : undefined;
      if (typeof repairCommit !== 'string' || !repairCommit) throw new Error('索引修复已提交，但缺少 Commit SHA');
      if (!globalThis.crypto?.subtle) throw new Error('当前环境不支持题目记录 SHA-256 校验');
      const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode((existing as Record<string, unknown>)['content'] as string));
      const contentSha256 = [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('');
      return { path, commitSha: repairCommit, contentSha256 };
    }
    if (staleSha) throw new Error('题目已被其他操作更新，请刷新审核队列后重试');
    if (indexEntry['humanReviewDecision'] != null) {
      throw new Error('题目已经审核，请刷新审核队列。');
    }
    const result = await write(JSON.stringify({
      action: 'update',
      repository,
      branch: 'main',
      path,
      content,
      sha,
      message: `review: update ${problemId} v${revisionText}`,
    }));
    if (!result.ok) throw new Error(result.observation || 'GitHub 题目写入失败');
    let response: unknown;
    try { response = JSON.parse(result.observation); } catch { throw new Error('GitHub 未返回可验证的提交结果'); }
    const commit = response && typeof response === 'object'
      ? (response as Record<string, unknown>)['commit'] : undefined;
    const commitSha = commit && typeof commit === 'object'
      ? (commit as Record<string, unknown>)['sha'] : undefined;
    if (typeof commitSha !== 'string' || !commitSha) throw new Error('GitHub 提交成功但缺少 Commit SHA');
    let updatedProblemSha = response && typeof response === 'object'
      ? ((response as Record<string, unknown>)['content'] as Record<string, unknown> | undefined)?.['sha'] : undefined;
    if (typeof updatedProblemSha !== 'string' || !/^[a-f0-9]{40}$/i.test(updatedProblemSha)) {
      const refreshed = await read(JSON.stringify({ action: 'file', repository, path, ref: 'main' }));
      if (!refreshed.ok) throw new Error('题目已写回，但无法读取新 SHA 更新审核索引：' + (refreshed.observation || ''));
      try { updatedProblemSha = (JSON.parse(refreshed.observation) as Record<string, unknown>)['sha']; }
      catch { throw new Error('题目已写回，但新 SHA 无法解析，审核索引需要修复'); }
    }
    if (typeof updatedProblemSha !== 'string' || !/^[a-f0-9]{40}$/i.test(updatedProblemSha)) {
      throw new Error('题目已写回，但 GitHub 未返回有效新 SHA，审核索引需要修复');
    }
    indexEntry['sha'] = updatedProblemSha;
    indexEntry['humanReviewDecision'] = (event as Record<string, unknown>)['decision'];
    (index as Record<string, unknown>)['updatedAt'] = new Date().toISOString();
    const indexWrite = await write(JSON.stringify({
      action: 'update',
      repository,
      branch: 'main',
      path: indexPath,
      content: JSON.stringify(index, null, 2) + '\n',
      sha: (indexResponse as Record<string, unknown>)['sha'],
      message: `review: update index for ${problemId} v${revisionText}`,
    }));
    if (!indexWrite.ok) throw new Error('题目已写回，但审核索引更新失败：' + (indexWrite.observation || '请检查 problems/index.json'));
    if (!globalThis.crypto?.subtle) throw new Error('当前环境不支持题目记录 SHA-256 校验');
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
    const contentSha256 = [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('');
    return { path, commitSha, contentSha256 };
  }

  private async executeLLM(
    appId: string,
    request: MiniAppLLMRequest,
    onEvent?: (event: MiniAppLLMEvent) => void,
    signal?: AbortSignal,
  ): Promise<MiniAppLLMResult> {
    if (signal?.aborted) throw new DOMException('AI 执行已停止', 'AbortError');
    if (!this.gateway.isReady()) throw new Error('尚未配置 LLM');
    if (!request || typeof request.prompt !== 'string' || !request.prompt.trim()
      || request.prompt.length > MAX_PROMPT_CHARS) {
      throw new Error('AI 任务指令无效或过长');
    }
    if (request.output && request.output.format !== 'json') throw new Error('暂不支持该模型输出格式');
    let schemaText = '';
    if (request.output?.schema !== undefined) {
      if (!request.output.schema || typeof request.output.schema !== 'object' || Array.isArray(request.output.schema)) {
        throw new Error('JSON Schema 必须是对象');
      }
      try {
        const serializedSchema = JSON.stringify(request.output.schema);
        if (typeof serializedSchema !== 'string') throw new Error('empty schema');
        schemaText = serializedSchema;
      } catch { throw new Error('JSON Schema 必须是可序列化对象'); }
      if (schemaText.length > 32_000) throw new Error('JSON Schema 过大');
    }
    const inputFiles = request.files ?? [];
    if (!Array.isArray(inputFiles) || inputFiles.length > 20 || inputFiles.some((file) =>
      !file || typeof file.name !== 'string' || typeof file.type !== 'string'
      || typeof file.arrayBuffer !== 'function')) {
      throw new Error('附件列表无效');
    }
    const prepared = inputFiles.length
      ? await prepareLocalFiles(inputFiles, request.pdfMode === 'images' ? 'images' : 'text', this.selectPdfPages,
        (filename, completed, total) => onEvent?.({
          type: 'progress', phase: 'prepare', message: `正在转换 ${filename}：${completed}/${total} 页`,
        }))
      : { attachments: [], notes: [] };
    if (signal?.aborted) throw new DOMException('AI 执行已停止', 'AbortError');

    let inputText = '';
    if (request.input !== undefined) {
      try {
        const serialized = JSON.stringify(request.input);
        if (typeof serialized !== 'string') throw new Error('输入为空');
        inputText = serialized;
      } catch { throw new Error('AI 任务输入必须是可序列化的数据'); }
      if (new TextEncoder().encode(inputText).byteLength > MAX_INPUT_BYTES) {
        throw new Error('AI 任务输入数据过大，请先通过小程序网络或存储接口整理数据');
      }
    }

    const userText = inputText
      ? request.prompt + '\n\n【业务输入数据】\n' + inputText
      : request.prompt;
    const userParts = [
      { type: 'text' as const, text: userText },
      ...attachmentsToModelParts(prepared.attachments),
      ...prepared.notes.map((note) => ({ type: 'text' as const, text: `[附件提示] ${note}` })),
    ];
    const messages: ModelMessage[] = [
      { role: 'system', content: getPromptText('miniapp.runtime.llm.system') },
      {
        role: 'user',
        content: prepared.attachments.length || prepared.notes.length ? userParts : userText,
      },
    ];
    onEvent?.({ type: 'progress', phase: 'prepare', message: '正在准备 AI 执行环境' });
    // 小程序模型只能使用本次应用允许的工具；禁止把宿主全局 KV 域和凭据型原语暴露给第三方应用。
    const scopedKvKit: KvKit = {
      ...this.kv,
      primitives: this.kv.primitives.filter((primitive) =>
        primitive.name.startsWith('output_') || primitive.name === 'format_convert',
      ),
      systemSuffix: '',
    };
    const kit = await buildChatToolKit({
      gateway: this.gateway,
      webTools: this.webTools,
      skills: this.skills,
      kvKit: scopedKvKit,
      operatorRegistry: this.operatorRegistry,
      getPreviousSkillIds: () => this.previousSkillIds.get(appId) ?? [],
      setPreviousSkillIds: (ids) => this.previousSkillIds.set(appId, ids),
    }, messages, false, false);
    onEvent?.({ type: 'progress', phase: 'prepare', message: '执行工具与技能已准备完成' });
    // 小程序通过 help(web) 按需发现公开网页 PDF / 图片读取工具，不默认暴露媒体工具。
    const helpKit = buildChatHelpToolKit({
      baseKit: kit,
      taskPlans: EMPTY_TOOL_KIT,
      taskResources: EMPTY_TOOL_KIT,
      sessionMemoryTools: undefined,
      githubKit: undefined,
    });
    const basePrompt = helpKit.systemPrompt;
    const systemPrompt = async (): Promise<string> => {
      const base = basePrompt === undefined
        ? ''
        : typeof basePrompt === 'function' ? await basePrompt() : basePrompt;
      const jsonContract = request.output?.format === 'json'
        ? '本次任务最终结果必须是严格 JSON，不得输出 Markdown 或解释。'
          + (schemaText ? ' 必须满足 Schema：' + schemaText : '')
        : '';
      return [base || CONVERSATION_SYSTEM_PROMPT, getPromptText('miniapp.runtime.llm.system'), jsonContract]
        .filter(Boolean).join('\n\n');
    };

    if (signal?.aborted) throw new DOMException('AI 执行已停止', 'AbortError');
    const result = await this.runtime.execute({
      tools: helpKit.tools,
      executors: helpKit.executors,
      systemPrompt,
      ...(helpKit.maxTurns !== undefined ? { maxTurns: helpKit.maxTurns } : {}),
      rethrow: isContextOverflowError,
      source: 'web',
    }, {
      messages,
      ...(signal ? { signal } : {}),
    }, {
      ...(request.output ? { output: request.output } : {}),
      ...(onEvent ? {
        onEvent: (event) => this.forwardEvent(event, onEvent),
      } : {}),
    });

    let data = result.data;
    let normalizedJsonBlob: Blob | undefined;
    const jsonFile = result.assistantAttachments.find((attachment) =>
      attachment.kind === 'file'
      && (attachment.mimeType.toLowerCase().includes('json') || attachment.label.toLowerCase().endsWith('.json')),
    );
    if (data === undefined && request.output?.format === 'json' && jsonFile?.kind === 'file'
      && jsonFile.blob.size <= 2 * 1024 * 1024) {
      data = await this.runtime.normalizeJsonOutput(await jsonFile.blob.text(), messages, request.output);
      const normalizedText = JSON.stringify(data, null, 2);
      if (typeof normalizedText !== 'string') throw new Error('生成的 JSON 数据无法序列化');
      normalizedJsonBlob = new Blob([normalizedText], { type: 'application/json;charset=utf-8' });
    }

    const files = result.assistantAttachments.flatMap((attachment) =>
      attachment.kind === 'file'
        ? [{
          name: attachment.label,
          mimeType: attachment.mimeType,
          blob: attachment === jsonFile && normalizedJsonBlob ? normalizedJsonBlob : attachment.blob,
          ...(attachment.characters !== undefined ? { characters: attachment.characters } : {}),
        }]
        : [],
    );
    return {
      text: result.reply,
      ...(data !== undefined ? { data } : {}),
      ...(files.length ? { files } : {}),
    };
  }

  private forwardEvent(
    event: LLMExecutionEvent,
    handler: (event: MiniAppLLMEvent) => void,
  ): void {
    if (event.type === 'text.delta') {
      handler({ type: 'text', text: event.text });
    } else if (event.type === 'text.reset') {
      handler({ type: 'text', text: '', reset: true });
    } else if (event.type === 'trace') {
      handler({
        type: 'progress',
        phase: event.step.phase,
        message: event.step.detail,
        ...(event.step.toolName ? { toolName: event.step.toolName } : {}),
        ...(event.step.ok !== undefined ? { ok: event.step.ok } : {}),
      });
    } else if (event.type === 'tool.progress') {
      handler({ type: 'progress', phase: 'tool_call', message: '模型正在准备工具调用', toolName: event.name });
    } else if (event.type === 'output.progress') {
      handler({
        type: 'output',
        filename: event.progress.filename,
        characters: event.progress.characters,
        status: event.progress.status,
      });
    }
  }
}
