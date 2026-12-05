/**
 * ChatUseCase 附件链路：本地文件在发送瞬间注入当前轮、工具附件落历史、
 * 不支持类型不编造内容。
 */
import { describe, it, expect, vi } from 'vitest';
import { ChatUseCase } from '../ChatUseCase';
import { WEB_READ_IMAGE_TOOL_NAME } from '../WebResourceTools';
import type { IModelGateway, ModelMessage } from '../../model/IModelGateway';
import type { IMessageRenderer } from '../../assistant/IMessageRenderer';
import type { ChatHistoryManager } from '../../assistant/ChatHistoryManager';
import type { KvKit } from '../../skill/kv/KvKit';
import type { SkillPrimitive } from '../../skill/SkillTypes';

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function renderer() {
  return {
    renderMessage: vi.fn().mockResolvedValue(undefined),
    clearMessages: vi.fn(), showTyping: vi.fn(), hideTyping: vi.fn(),
    showCountdownJump: vi.fn(),
    renderPluginTrace: vi.fn().mockResolvedValue(undefined),
    renderAttachments: vi.fn(), showOutputProgress: vi.fn(), hideOutputProgress: vi.fn(),
    beginPluginTrace: vi.fn().mockReturnValue(true),
    appendPluginTraceStep: vi.fn(),
    finishPluginTrace: vi.fn(),
  } as unknown as IMessageRenderer;
}

function history() {
  const store: Array<{ role: 'user' | 'assistant'; content: string; attachments?: unknown[] }> = [];
  const h = {
    store,
    getMessages: vi.fn(() => store),
    addMessage: vi.fn(async (m: typeof store[number]) => {
      const saved = { ...m, timestamp: 1 };
      store.push(saved);
      return saved;
    }),
    setCurrentSessionTitle: vi.fn().mockResolvedValue(undefined),
    getCurrentSession: vi.fn(() => null),
    appendAttachmentsToLastUser: vi.fn(async (a: unknown[]) => {
      for (let i = store.length - 1; i >= 0; i--) {
        if (store[i]!.role === 'user') {
          store[i]!.attachments = [...(store[i]!.attachments ?? []), ...a];
          return;
        }
      }
    }),
  };
  return h as unknown as ChatHistoryManager & { store: typeof store; addMessage: ReturnType<typeof vi.fn> };
}

const webTools = {
  proxyUrl: 'https://api.weiqi.lol', timeoutMs: 60_000,
  fetchImpl: vi.fn(async () => ({
    ok: true, status: 200, statusText: 'OK',
    headers: new Headers({ 'content-type': 'image/png' }),
    arrayBuffer: async () => new Uint8Array(PNG_MAGIC).buffer,
  })) as unknown as typeof fetch,
};

/** 记录每轮 messages，最后一步给最终文本 */
function gateway(steps: Array<{ text: string; toolCalls?: Array<{ id: string; name: string; arguments: string }> }>) {
  const calls: ModelMessage[][] = [];
  let i = 0;
  return {
    calls,
    isReady: () => true,
    execute: vi.fn(async (req: { messages: ModelMessage[] }) => {
      calls.push(req.messages.map((m) => ({ ...m })));
      const s = steps[Math.min(i++, steps.length - 1)]!;
      return { text: s.text, truncated: false, ...(s.toolCalls ? { toolCalls: s.toolCalls } : {}) };
    }),
  } as unknown as IModelGateway & { calls: ModelMessage[][] };
}

function make(gw: IModelGateway, h: ChatHistoryManager, r: IMessageRenderer): ChatUseCase {
  return new ChatUseCase(gw, h, r, undefined, () => 'chat', webTools);
}

const localPng = (name = 'board.png') => ({
  name,
  type: 'image/png',
  arrayBuffer: async () => new Uint8Array(PNG_MAGIC).buffer,
});

describe('ChatUseCase 本地附件', () => {
  it('本地 PDF 转为页面图片注入模型，原件保留在同一个历史附件中', async () => {
    const originalDocument = (globalThis as typeof globalThis & { pdfjsLib?: unknown }).pdfjsLib;
    const rendered: number[] = [];
    vi.stubGlobal('pdfjsLib', {
      GlobalWorkerOptions: { workerSrc: '' },
      getDocument: () => ({ promise: Promise.resolve({
        numPages: 2,
        getPage: async (pageNumber: number) => ({
          getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
          render: () => ({ promise: Promise.resolve().then(() => { rendered.push(pageNumber); }) }),
        }),
        destroy: async () => undefined,
      }) }),
    });
    vi.stubGlobal('document', {
      createElement: () => ({ width: 0, height: 0, getContext: () => ({}), toDataURL: () => 'data:image/png;base64,cGFnZQ==' }),
    });
    try {
      const h = history();
      const gw = gateway([{ text: '已读取 PDF' }]);
      const progress = vi.fn();
      const bytes = new TextEncoder().encode('%PDF-1.7 fake');
      const pdf = { name: '对阵表.pdf', type: 'application/pdf', arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
      await make(gw, h, renderer()).send('识别对阵', { files: [pdf], pdfMode: 'images', onPdfProgress: progress });
      const user = gw.calls[0]!.at(-1)!;
      expect(Array.isArray(user.content)).toBe(true);
      const parts = user.content as Array<{ type: string; label?: string; uri?: string }>;
      expect(parts.filter((part) => part.type === 'image')).toHaveLength(2);
      expect(parts.every((part) => part.type !== 'file')).toBe(true);
      expect(rendered).toEqual([1, 2]);
      expect(progress).toHaveBeenCalledWith('对阵表.pdf', 0, 2);
      expect(progress).toHaveBeenCalledWith('对阵表.pdf', 2, 2);
      expect(h.store[0]!.attachments?.[0]).toMatchObject({
        kind: 'pdf-images', label: '对阵表.pdf', pages: [{ pageNumber: 1 }, { pageNumber: 2 }],
      });
      expect((h.store[0]!.attachments?.[0] as { originalDataUri?: string }).originalDataUri)
        .toMatch(/^data:application\/pdf;base64,/);
    } finally {
      vi.unstubAllGlobals();
      if (originalDocument) (globalThis as typeof globalThis & { pdfjsLib?: unknown }).pdfjsLib = originalDocument;
    }
  });


  it('PDF 默认提取文字发送，不触发页面图片转换，并保留原始 PDF 下载数据', async () => {
    const originalDocument = (globalThis as typeof globalThis & { pdfjsLib?: unknown }).pdfjsLib;
    vi.stubGlobal('pdfjsLib', {
      GlobalWorkerOptions: { workerSrc: '' },
      getDocument: () => ({ promise: Promise.resolve({
        numPages: 1,
        getPage: async () => ({ getTextContent: async () => ({ items: [{ str: '第一轮：黑方 张三' }, { str: '白方 李四' }] }) }),
        destroy: async () => undefined,
      }) }),
    });
    try {
      const h = history();
      const gw = gateway([{ text: '已读取 PDF 文字' }]);
      const bytes = new TextEncoder().encode('%PDF-1.7 fake');
      const pdf = { name: '对阵表.pdf', type: 'application/pdf', arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
      await make(gw, h, renderer()).send('识别对阵', { files: [pdf] });
      const user = gw.calls[0]!.at(-1)!;
      expect(Array.isArray(user.content)).toBe(true);
      const parts = user.content as Array<{ type: string; text?: string }>;
      expect(parts.some((part) => part.type === 'text' && part.text?.includes('第一轮：黑方 张三'))).toBe(true);
      expect(parts.some((part) => part.type === 'image')).toBe(false);
      expect(h.store[0]!.attachments?.[0]).toMatchObject({ kind: 'pdf-text', label: '对阵表.pdf', text: expect.stringContaining('第一轮：黑方 张三') });
      expect((h.store[0]!.attachments?.[0] as { originalDataUri?: string }).originalDataUri).toMatch(/^data:application\/pdf;base64,/);
    } finally {
      vi.unstubAllGlobals();
      if (originalDocument) (globalThis as typeof globalThis & { pdfjsLib?: unknown }).pdfjsLib = originalDocument;
    }
  });

  it('本地图片注入当前轮消息的多模态 part，且作为独立附件落历史（不进 content）', async () => {
    const h = history();
    const gw = gateway([{ text: '这是星位开局' }]);
    await make(gw, h, renderer()).send('这是什么？', { files: [localPng()] });
    const lastUser = gw.calls[0]!.at(-1)!;
    expect(lastUser.role).toBe('user');
    expect(Array.isArray(lastUser.content)).toBe(true);
    const parts = lastUser.content as Array<{ type: string; uri?: string }>;
    expect(parts.some((p) => p.type === 'image' && p.uri?.startsWith('data:image/png;base64,'))).toBe(true);
    expect(parts.filter((p) => p.type === 'image')).toHaveLength(1); // 历史已带附件，不再由 localParts 重复注入
    // 历史里 content 是纯文本，附件独立字段
    expect(h.store[0]!.content).toBe('这是什么？');
    expect(h.store[0]!.attachments?.[0]).toMatchObject({ kind: 'image', label: 'board.png' });
    expect(JSON.stringify(h.store[0]!.content)).not.toContain('base64');
  });

  it('下一轮追问从历史附件恢复图片，且每轮只注入一次', async () => {
    const h = history();
    const gw = gateway([{ text: '识别结果' }, { text: '继续分析' }]);
    const useCase = make(gw, h, renderer());
    await useCase.send('先看图', { files: [localPng()] });
    await useCase.send('继续分析');
    const secondTurnUser = gw.calls[1]!.find((message) => message.role === 'user')!;
    const parts = secondTurnUser.content as Array<{ type: string }>;
    expect(parts.filter((part) => part.type === 'image')).toHaveLength(1);
  });

  it('只有 CSV 附件而没有输入指令时，默认请求赛事导入草稿', async () => {
    const h = history();
    const gw = gateway([{ text: '已识别' }]);
    const bytes = new TextEncoder().encode('台次,黑方,白方\n1,张三,李四');
    const csv = { name: '对阵表.csv', type: 'text/csv', arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
    await make(gw, h, renderer()).send('', { files: [csv] });
    expect(h.store[0]!.content).toContain('导入我附加的赛事对阵表');
  });

  it('不支持的文件类型给可见提示，不编造内容、不阻断其它附件', async () => {
    const h = history();
    const gw = gateway([{ text: 'ok' }]);
    const r = renderer();
    const bad = { name: 'x.bin', type: 'application/octet-stream', arrayBuffer: async () => new ArrayBuffer(3) };
    await make(gw, h, r).send('看看', { files: [bad, localPng()] });
    const bubble = (r.renderMessage as ReturnType<typeof vi.fn>).mock.calls[0]![0] as string;
    expect(bubble).toContain('不支持的文件类型');
    expect(h.store[0]!.attachments).toHaveLength(1); // 只有图片落历史
  });

  it('CSV 作为独立文本附件完整进入模型上下文，聊天历史只保存简短指令', async () => {
    const h = history();
    const gw = gateway([{ text: '已识别对阵表' }]);
    const csvText = '台次,黑方,白方,黑方积分,白方积分\n1,张三,李四,2,1\n2,王五,赵六,1,2';
    const bytes = new TextEncoder().encode(csvText);
    const csv = {
      name: '第一轮对阵.csv', type: 'text/csv',
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    };

    await make(gw, h, renderer()).send('导入这份赛事对阵表', { files: [csv] });

    const userMessage = gw.calls[0]!.at(-1)!;
    expect(Array.isArray(userMessage.content)).toBe(true);
    const parts = userMessage.content as Array<{ type: string; text?: string }>;
    expect(parts.some((part) => part.type === 'text' && part.text?.includes(csvText))).toBe(true);
    expect(h.store[0]!.content).toBe('导入这份赛事对阵表');
    expect(h.store[0]!.attachments?.[0]).toMatchObject({ kind: 'text-file', label: '第一轮对阵.csv', text: csvText });
  });

  it('纯附件无文字时补明确问题，不对着图片猜意图', async () => {
    const h = history();
    const gw = gateway([{ text: 'ok' }]);
    await make(gw, h, renderer()).send('', { files: [localPng()] });
    expect(h.store[0]!.content).toContain('请阅读我附加的文件');
  });
});

describe('ChatUseCase 工具附件落历史（多轮追问）', () => {
  it('web_read_image 读到的图片补写进最后一条 user 消息', async () => {
    const h = history();
    const gw = gateway([
      { text: '', toolCalls: [{ id: 'help-files', name: 'help', arguments: '{"module":"files"}' }] },
      {
        text: '',
        toolCalls: [{
          id: 'c1', name: WEB_READ_IMAGE_TOOL_NAME,
          arguments: '{"url":"https://example.com/board.png"}',
        }],
      },
      { text: '图上是小目' },
    ]);
    await make(gw, h, renderer()).send('看看 https://example.com/board.png');
    // addMessage 两次（user + assistant），补写发生在 user 上
    expect(h.store[0]!.attachments?.[0]).toMatchObject({ kind: 'image' });
    expect(h.store[0]!.content).toBe('看看 https://example.com/board.png');
    expect(h.store[1]!.attachments).toBeUndefined(); // 不落在 assistant 上
  });
});


describe('ChatUseCase 输出文件附件交付', () => {
  it('将 KvKit 原语返回的 assistantAttachment 传到历史和消息渲染器', async () => {
    const h = history();
    const r = renderer();
    const file = { kind: 'file' as const, blob: new Blob(['# 模拟试卷']), mimeType: 'text/markdown', label: '模拟试卷.md', outputTaskId: 'task-1' };
    let progressListener: ((progress: {
      taskId: string; filename: string; format: 'markdown'; characters: number; status: 'writing' | 'completed';
    }) => void) | undefined;
    const primitive: SkillPrimitive = {
      name: 'output_finalize',
      definition: { name: 'output_finalize', description: 'finalize', parameters: { type: 'object', properties: {}, required: [] } },
      idempotent: true, outputSchema: {}, kind: 'io',
      execute: async () => {
        progressListener?.({ taskId: 'task-1', filename: '模拟试卷.md', format: 'markdown', characters: 1286, status: 'writing' });
        return { ok: true, observation: 'file ready', detail: '生成文件', preparatory: true, assistantAttachment: file };
      },
    };
    const setProgressListener = vi.fn((listener?: typeof progressListener) => {
      progressListener = listener;
    });
    const kvKit = {
      primitives: [primitive], systemSuffix: '', service: {},
      outputService: { setProgressListener }, outputWorkflowOperators: [],
    } as unknown as KvKit;
    let modelCall = 0;
    const gw = {
      isReady: () => true,
      execute: vi.fn(async (request: { onText?: (delta: string) => void; onToolCallProgress?: (name: string, args: string) => void }) => {
        if (modelCall++ === 0) {
          progressListener?.({ taskId: 'task-1', filename: '模拟试卷.md', format: 'markdown', characters: 0, status: 'writing' });
          request.onToolCallProgress?.('output_append', '{"taskId":"task-1","content":"# 深圳中考英语');
          request.onText?.('正在准备文件');
          return { text: '', truncated: false, toolCalls: [{ id: 'out-1', name: 'output_finalize', arguments: '{}' }] };
        }
        request.onText?.('试卷已生成。');
        return { text: '试卷已生成。', truncated: false };
      }),
    } as unknown as IModelGateway;
    r.beginStreamingMessage = vi.fn().mockReturnValue(true);
    r.appendStreamingMessage = vi.fn();
    r.finishStreamingMessage = vi.fn();
    const useCase = new ChatUseCase(gw, h, r, undefined, () => 'chat', webTools, undefined, kvKit);
    await useCase.send('生成一份试卷');

    expect(h.store.at(-1)?.attachments).toEqual([file]);
    const assistantRender = (r.finishStreamingMessage as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    expect(assistantRender[0]).toBe('试卷已生成。');
    expect(assistantRender[4]).toEqual([file]);
    expect((r.renderAttachments as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    expect((r.showOutputProgress as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith('正在生成 模拟试卷.md · 1,286 字');
    expect((r.showOutputProgress as ReturnType<typeof vi.fn>).mock.calls).toContainEqual(['正在生成 模拟试卷.md · 8 字']);
    expect((r.hideOutputProgress as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    // 普通打字提示可以随流式正文隐藏；文件进度由独立节点持续展示。
    expect((r.hideTyping as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(3);
    expect(setProgressListener).toHaveBeenLastCalledWith(undefined);
  });
});
