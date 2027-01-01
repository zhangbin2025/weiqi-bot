import type { ExplainerModelInfo, ExplainerProblem } from '@weiqi/explainer';

export interface MiniAppResourceFile {
  name: string;
  type: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface MiniAppOutputRequest { title?: string; subtitle?: string; markdown: string; chatHandoff?: unknown; }

export interface MiniAppInputRequestOptions {
  mode?: 'default' | 'file-confirm';
  title?: string;
  submitText?: string;
  cancelText?: string;
  hint?: string;
  placeholder?: string;
  attachText?: string;
}

export interface MiniAppInputResult {
  text: string;
  files: MiniAppResourceFile[];
  pdfMode: 'text' | 'images';
}

export interface MiniAppLLMRequest {
  /** 本次 AI 任务的业务指令；上下文管理由宿主负责。 */
  prompt: string;
  /** 业务输入，可为对象、数组或文本。 */
  input?: unknown;
  /** 由宿主输入组件选取的文件；二进制读取和多模态转换仍在宿主完成。 */
  files?: MiniAppResourceFile[];
  pdfMode?: 'text' | 'images';
  /** 可选的结构化 JSON 输出约束。 */
  output?: {
    format: 'json';
    schema?: Record<string, unknown>;
  };
}

export interface MiniAppLLMFile {
  name: string;
  mimeType: string;
  blob: Blob;
  characters?: number;
}

export interface MiniAppLLMResult {
  text: string;
  data?: unknown;
  files?: MiniAppLLMFile[];
}

export interface MiniAppPuzzleRandomOptions {
  type?: string;
  difficulty?: string;
}

export interface MiniAppPuzzleStone {
  x: number;
  y: number;
  color: 'black' | 'white';
}

export interface MiniAppPuzzleVariation {
  id: string;
  role: 'correct' | 'incorrect' | 'alternative' | 'unknown';
  moves: Array<
    | { color: 'black' | 'white'; kind: 'pass' }
    | { color: 'black' | 'white'; kind: 'play'; x: number; y: number }
  >;
}

export interface MiniAppPuzzleResult {
  /** 稳定题目 ID，与 weiqi-evolution 导入题库时使用的 ID 一致。 */
  problemId: string;
  sourceReference: string;
  title: string;
  puzzleType: string;
  difficulty: string;
  date: string;
  boardSize: 9 | 13 | 19;
  nextPlayer: 'black' | 'white';
  stones: MiniAppPuzzleStone[];
  /** 完整根到叶答案分支；role 来自 SGF 中的正解/失败/变化图注释。 */
  variations: MiniAppPuzzleVariation[];
  /** 由宿主 WebBoard 渲染，仅用于小程序展示；不得传给 LLM。 */
  imageDataUrl: string;
}

export interface MiniAppGitHubWriteResult {
  path: string;
  commitSha?: string;
  contentSha256: string;
}

export interface MiniAppExplainerApi {
  status(): Promise<{ available: boolean; model?: ExplainerModelInfo; error?: string }>;
  analyze(problem: ExplainerProblem): Promise<{
    understanding: Record<string, unknown>;
    model: ExplainerModelInfo;
  }>;
  openModelDialog(): Promise<void>;
}

export interface MiniAppGitHubApi {
  status(): Promise<{ enabled: boolean }>;
  savePrediction(record: Record<string, unknown>): Promise<MiniAppGitHubWriteResult>;
  saveFeedback(record: Record<string, unknown>): Promise<MiniAppGitHubWriteResult>;
  readFile(path: string): Promise<string>;
  listDirectory(path: string, page?: number): Promise<unknown[]>;
  writeFile(path: string, content: string, sha?: string): Promise<MiniAppGitHubWriteResult>;
  listWorkflowRuns(perPage?: number): Promise<{ workflow_runs: Record<string, unknown>[] }>;
}

/** 控制宿主执行进度 UI；事件订阅与进度 UI 显示相互独立。 */
export interface MiniAppLLMOptions {
  /** 默认 true；设为 false 时仅隐藏宿主进度弹层，不影响执行。 */
  showProgress?: boolean;
  /** 可选的本次调用等待超时（毫秒）；不传则一直等待宿主响应。 */
  timeoutMs?: number;
  onEvent?: (event: MiniAppLLMEvent) => void;
  /** 宿主内部取消信号，不通过 iframe 暴露。 */
  signal?: AbortSignal;
}

export type MiniAppLLMEvent =
  | { type: 'text'; text: string; reset?: boolean }
  | { type: 'progress'; phase: string; message: string; toolName?: string; ok?: boolean }
  | { type: 'output'; filename: string; characters: number; status: 'writing' | 'completed' };

export interface MiniAppManifest {
  id: string;
  name: string;
  description: string;
  version: string;
  entry: 'index.html';
  category?: string;
  fileInput?: { formats: Array<'pdf' | 'image' | 'text' | '*'> };
}

export interface MiniAppCatalogRef {
  registryUrl: string;
  resourceId: string;
}

export interface MiniAppBundle {
  manifest: MiniAppManifest;
  /** index.html；保留为便捷兼容字段，实际工程文件以 files 为准。 */
  html: string;
  files: Record<string, string>;
  createdAt: number;
  updatedAt: number;
  /** 宿主记录的最近启动时间，不受小程序内容编辑影响。 */
  lastUsedAt?: number;
  catalogRef?: MiniAppCatalogRef;
}

/** 只包含不敏感的运行诊断元数据；禁止携带请求正文、响应正文、文件内容或凭据。 */
export interface MiniAppDiagnosticEntry {
  timestamp: number;
  level: 'info' | 'warn' | 'error';
  source: 'lifecycle' | 'runtime' | 'resource' | 'csp' | 'api';
  event: string;
  message?: string;
  api?: string;
  durationMs?: number;
  ok?: boolean;
  status?: number;
}

export type MiniAppRequest =
  | { id: string; type: 'input.request'; options?: MiniAppInputRequestOptions }
  | { id: string; type: 'pdf.exportPages'; file: MiniAppResourceFile; pages: number[]; filename?: string; open?: boolean }
  | { id: string; type: 'clipboard.write'; text: string }
  | { id: string; type: 'output.show'; request: MiniAppOutputRequest }
  | { id: string; type: 'llm.execute'; request: MiniAppLLMRequest; options?: Pick<MiniAppLLMOptions, 'showProgress' | 'timeoutMs'> }
  | { id: string; type: 'puzzle.random'; options?: MiniAppPuzzleRandomOptions }
  | { id: string; type: 'puzzle.render'; position: Pick<MiniAppPuzzleResult, 'boardSize' | 'stones'> }
  | { id: string; type: 'explainer.status' }
  | { id: string; type: 'explainer.analyze'; problem: ExplainerProblem }
  | { id: string; type: 'explainer.open-model-dialog' }
  | { id: string; type: 'github.status' }
  | { id: string; type: 'github.prediction.save' | 'github.feedback.save'; record: Record<string, unknown> }
  | { id: string; type: 'github.file.read'; path: string }
  | { id: string; type: 'github.directory.list'; path: string; page?: number }
  | { id: string; type: 'github.file.write'; path: string; content: string; sha?: string }
  | { id: string; type: 'github.workflow-runs.list'; perPage?: number }
  | { id: string; type: 'storage.get'; key: string }
  | { id: string; type: 'storage.set'; key: string; value: unknown }
  | { id: string; type: 'network.fetch'; url: string; headers?: Record<string, string> }
  | { id: string; type: 'navigation.open'; path: string; label?: string; query?: Record<string, string>; handoff?: unknown }
  | { id: string; type: 'audio.record.start' | 'audio.record.stop' | 'audio.record.cancel' | 'audio.list' | 'audio.play' | 'audio.delete' | 'audio.rename' | 'audio.download' | 'audio.open' | 'audio.export'; recordId?: string; name?: string; filename?: string }
  | { id: string; type: 'audio.import'; name: string; mimeType: string; data: string }
  | { id: string; type: 'audio.backup.export'; content: string; filename: string }
  | { id: string; type: 'audio.pause' | 'audio.resume' | 'audio.stop' }
  | { id: string; type: 'p2p.room-state.get'; roomId: string }
  | { id: string; type: 'p2p.room-state.put'; roomId: string; expectedVersion: number; data: Record<string, unknown> }
  | { id: string; type: 'p2p.room-state.delete'; roomId: string; expectedVersion: number }
  | { id: string; type: 'p2p.create'; roomId?: string }
  | { id: string; type: 'p2p.join'; roomId: string; secret: string }
  | { id: string; type: 'p2p.message.send'; sessionId: string; text: string }
  | { id: string; type: 'p2p.file.send'; sessionId: string; name: string; file: Blob }
  | { id: string; type: 'p2p.audio.send'; sessionId: string; recordId: string }
  | { id: string; type: 'p2p.file.pause' | 'p2p.file.resume' | 'p2p.file.cancel'; sessionId: string; transferId: string }
  | { id: string; type: 'p2p.file.download'; fileId: string }
  | { id: string; type: 'p2p.file.open'; filename: string; mimeType: string }
  | { id: string; type: 'p2p.disconnect'; sessionId: string };

export interface MiniAppNetworkResponse {
  url: string;
  status: number;
  statusText: string;
  contentType: string;
  ok: boolean;
  text: string;
}

export interface MiniAppResponse {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface MiniAppAudioRecord {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  durationMs: number;
  createdAt: number;
}

export interface MiniAppAudioApi {
  record: {
    start(): Promise<{ startedAt: number }>;
    stop(): Promise<MiniAppAudioRecord>;
    pause(): Promise<void>;
    resume(): Promise<void>;
    cancel(): Promise<void>;
  };
  list(): Promise<MiniAppAudioRecord[]>;
  delete(id: string): Promise<void>;
  rename(id: string, name: string): Promise<MiniAppAudioRecord>;
  download(id: string): Promise<void>;
  exportRecording(id: string): Promise<{ name: string; mimeType: string; data: string }>;
  exportBackup(content: string, filename: string): Promise<void>;
  importRecording(name: string, mimeType: string, data: string): Promise<MiniAppAudioRecord>;
  open(id: string, filename?: string): Promise<void>;
  play(id: string): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<void>;
}


export type MiniAppP2PEvent =
  | { type: 'state'; sessionId: string; state: string; message?: string }
  | { type: 'message'; sessionId: string; text: string; receivedAt: number }
  | { type: 'file'; sessionId: string; fileId?: string; audioRecordId?: string; durationMs?: number; name: string; mimeType: string; size: number; saved: boolean; saveError?: string }
  | { type: 'file-progress'; sessionId: string; id: string; direction: 'send' | 'receive'; transferred: number; total: number }
  | { type: 'file-transfer'; sessionId: string; id: string; direction: 'send' | 'receive'; status: 'started' | 'completed' | 'cancelled' | 'failed' | 'paused' | 'resumed'; message?: string }
  | { type: 'error'; sessionId: string; message: string };

export interface MiniAppRoomState {
  roomId: string;
  version: number;
  data: Record<string, unknown> | null;
  deleted: boolean;
  updatedAt: string | null;
}

export interface MiniAppP2PApi {
  getRoomState(roomId: string): Promise<MiniAppRoomState>;
  putRoomState(roomId: string, expectedVersion: number, data: Record<string, unknown>): Promise<MiniAppRoomState>;
  deleteRoomState(roomId: string, expectedVersion: number): Promise<{ roomId: string; version: number; deleted: true }>;
  create(roomId?: string): Promise<{ sessionId: string; roomId: string; secret: string }>;
  join(roomId: string, secret: string): Promise<{ sessionId: string }>;
  sendMessage(sessionId: string, text: string): Promise<void>;
  sendFile(sessionId: string, file: Blob, name: string): Promise<string>;
  pauseFile(sessionId: string, transferId: string): Promise<void>;
  resumeFile(sessionId: string, transferId: string): Promise<void>;
  cancelFile(sessionId: string, transferId: string): Promise<void>;
  download(fileId: string): Promise<void>;
  openFile(filename: string, mimeType: string): Promise<void>;
  sendAudio(sessionId: string, recordId: string): Promise<string>;
  disconnect(sessionId: string): Promise<void>;
  onEvent(listener: (event: MiniAppP2PEvent) => void): () => void;
}

export interface MiniAppPdfExportOptions {
  pages: number[];
  filename?: string;
  open?: boolean;
}

export interface MiniAppPdfExportResult {
  name: string;
  mimeType: string;
  size: number;
  pages: number[];
}

export interface MiniAppHostApi {
  input: { request(options?: MiniAppInputRequestOptions): Promise<MiniAppInputResult | null> };
  pdf: { exportPages(file: MiniAppResourceFile, options: MiniAppPdfExportOptions): Promise<MiniAppPdfExportResult> };
  output: { show(request: MiniAppOutputRequest): Promise<void> };
  audio: MiniAppAudioApi;
  p2p: MiniAppP2PApi;
  llm: {
    execute(request: MiniAppLLMRequest, options?: MiniAppLLMOptions | ((event: MiniAppLLMEvent) => void)): Promise<MiniAppLLMResult>;
  };
  puzzle: {
    random(options?: MiniAppPuzzleRandomOptions): Promise<MiniAppPuzzleResult>;
    render(position: Pick<MiniAppPuzzleResult, 'boardSize' | 'stones'>): Promise<string>;
  };
  explainer: MiniAppExplainerApi;
  github: MiniAppGitHubApi;
  get(key: string): Promise<unknown | null>;
  set(key: string, value: unknown): Promise<void>;
  fetch(url: string, headers?: Record<string, string>): Promise<MiniAppNetworkResponse>;
  navigate(path: string, label?: string, query?: Record<string, string>, handoff?: unknown): Promise<void>;
}
