import { describe, expect, it, vi } from 'vitest';
import { MiniAppSandbox } from '../MiniAppSandbox';
import { MiniAppExecutionProgress } from '../MiniAppExecutionProgress';
import type { MiniAppHostApi, MiniAppLLMOptions, MiniAppLLMRequest } from '../../../../../../application/mini-app/MiniAppTypes';

function createHostApi() {
  const execute = vi.fn(async (_request: MiniAppLLMRequest, options?: MiniAppLLMOptions) => {
    options?.onEvent?.({ type: 'text', text: '模型输出' });
    return { text: '执行完成' };
  });
  const api = {
    input: { request: vi.fn(async () => null) },
    pdf: { exportPages: vi.fn(async () => ({ name: 'out.pdf', mimeType: 'application/pdf', size: 10, pages: [1, 3] })) },
    output: { show: vi.fn(async () => {}) },
    llm: { execute },
    p2p: {
      getRoomState: vi.fn(async () => ({ roomId: 'a1b2', version: 1, data: { schemaVersion: 1 }, deleted: false, updatedAt: null })),
      putRoomState: vi.fn(async (_roomId: string, _version: number, _data: Record<string, unknown>) => ({ roomId: 'a1b2', version: 2, data: { schemaVersion: 1 }, deleted: false, updatedAt: null })),
      deleteRoomState: vi.fn(async () => ({ roomId: 'a1b2', version: 3, deleted: true as const })),
      create: vi.fn(async () => ({ sessionId: 'session-1', roomId: 'ROOM123', secret: 'secret-123' })),
      join: vi.fn(async () => ({ sessionId: 'session-2' })),
      sendMessage: vi.fn(async () => {}),
      sendFile: vi.fn(async () => 'transfer-1'),
      sendAudio: vi.fn(async () => 'voice-transfer-1'),
      pauseFile: vi.fn(async () => {}),
      resumeFile: vi.fn(async () => {}),
      cancelFile: vi.fn(async () => {}),
      download: vi.fn(async () => {}),
      openFile: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
      onEvent: vi.fn(() => () => {}),
    },
    audio: {
      record: {
        start: vi.fn(async () => ({ startedAt: 1 })),
        stop: vi.fn(async () => ({ id: 'record-1', name: 'test', mimeType: 'audio/webm', size: 10, durationMs: 1000, createdAt: 1 })),
        cancel: vi.fn(async () => {}),
      },
      list: vi.fn(async () => []),
      delete: vi.fn(async () => {}),
      rename: vi.fn(async () => ({ id: 'record-1', name: '会议记录', mimeType: 'audio/webm', size: 10, durationMs: 1000, createdAt: 1 })),
      download: vi.fn(async () => {}),
      open: vi.fn(async () => {}),
      play: vi.fn(async () => {}),
      pause: vi.fn(async () => {}),
      resume: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
    },
    get: vi.fn(async () => null),
    set: vi.fn(async () => {}),
    fetch: vi.fn(async () => ({ url: '', status: 200, statusText: 'OK', contentType: 'text/plain', ok: true, text: '' })),
    plm: {
      status: vi.fn(async () => ({ available: true, model: { modelId: 'weiqi-plm', version: 'plm-test', trainingProblemCount: 1, conceptCount: 34, featureCount: 59 } })),
      analyze: vi.fn(async (problem) => ({ understanding: { problemId: problem.problemId }, model: { modelId: 'weiqi-plm', version: 'plm-test', trainingProblemCount: 1, conceptCount: 34, featureCount: 59 } })),
      openModelDialog: vi.fn(async () => {}),
    },
    github: {
      status: vi.fn(async () => ({ enabled: true })),
      savePrediction: vi.fn(async () => ({ path: 'teacher/experience/predictions/p-1.json', commitSha: 'commit-1', contentSha256: 'a'.repeat(64) })),
      saveFeedback: vi.fn(async () => ({ path: 'teacher/experience/feedback/f-1.json', commitSha: 'commit-2', contentSha256: 'b'.repeat(64) })),
      writeFile: vi.fn(async () => ({ path: 'problems/p-1/v1.json', commitSha: 'commit-3', contentSha256: 'c'.repeat(64) })),
    },
    navigate: vi.fn(async () => {}),
  } as unknown as MiniAppHostApi;
  return { api, execute };
}

async function sendLLMRequest(frame: HTMLIFrameElement, showProgress?: boolean, timeoutMs?: number): Promise<void> {
  window.dispatchEvent(new MessageEvent('message', {
    source: frame.contentWindow,
    data: {
      channel: 'weiqi-mini-app:request',
      payload: {
        id: 'execution-1',
        type: 'llm.execute',
        request: { prompt: '请回答' },
        ...(showProgress !== undefined || timeoutMs !== undefined ? { options: { ...(showProgress !== undefined ? { showProgress } : {}), ...(timeoutMs !== undefined ? { timeoutMs } : {}) } } : {}),
      },
    },
  }));
}

describe('MiniAppSandbox input request options', () => {
  it('将精简文件确认配置传递给宿主输入面板', async () => {
    const { api } = createHostApi();
    const sandbox = new MiniAppSandbox(api);
    const container = document.createElement('div');
    document.body.append(container);
    sandbox.mount(container, '<!doctype html><html><body></body></html>');
    const frame = container.querySelector('iframe')!;
    const options = { mode: 'file-confirm', title: '发送文件', submitText: '发送', cancelText: '取消' };
    window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      data: { channel: 'weiqi-mini-app:request', payload: { id: 'input-confirm-1', type: 'input.request', options } },
    }));
    await vi.waitFor(() => expect(api.input.request).toHaveBeenCalledWith(options));
    sandbox.unmount();
    container.remove();
  });
});

describe('MiniAppSandbox execution progress visibility', () => {
  it('执行弹层只保留停止按钮，点击后显示停止中状态', () => {
    const onStop = vi.fn();
    const progress = new MiniAppExecutionProgress(onStop);
    progress.begin('execution-1');
    expect(progress.element.textContent).toContain('AI 正在执行');
    expect(progress.element.textContent).not.toContain('收起');
    const stop = progress.element.querySelector('button')!;
    expect(stop.textContent).toBe('停止');
    stop.click();
    expect(onStop).toHaveBeenCalledWith('execution-1');
    expect(progress.element.textContent).toContain('正在停止…');
    progress.finish('execution-1', undefined, true);
    expect(progress.element.textContent).toContain('AI 已停止');
    progress.dispose();
  });

  it('默认展示宿主执行进度', async () => {
    const { api, execute } = createHostApi();
    const onStart = vi.fn();
    const onEvent = vi.fn();
    const onFinish = vi.fn();
    const sandbox = new MiniAppSandbox(api, onStart, onEvent, onFinish);
    const container = document.createElement('div');
    document.body.append(container);
    sandbox.mount(container, '<!doctype html><html><body></body></html>');
    const frame = container.querySelector('iframe')!;
    await sendLLMRequest(frame);
    await vi.waitFor(() => expect(onFinish).toHaveBeenCalledWith('execution-1'));
    expect(onStart).toHaveBeenCalledWith('execution-1');
    expect(onEvent).toHaveBeenCalledWith('execution-1', { type: 'text', text: '模型输出' });
    expect(execute).toHaveBeenCalledWith(
      { prompt: '请回答' },
      expect.objectContaining({ onEvent: expect.any(Function) }),
    );
    sandbox.unmount();
    container.remove();
  });

  it('停止按钮触发的取消信号会传给宿主执行，并作为停止而非失败结束', async () => {
    const { api, execute } = createHostApi();
    execute.mockImplementation((_request, options) => new Promise<{ text: string }>((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const onFinish = vi.fn();
    const sandbox = new MiniAppSandbox(api, undefined, undefined, onFinish);
    const container = document.createElement('div');
    document.body.append(container);
    sandbox.mount(container, '<!doctype html><html><body></body></html>');
    const frame = container.querySelector('iframe')!;
    await sendLLMRequest(frame);
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    const signal = execute.mock.calls[0]?.[1]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    sandbox.stopLLM('execution-1');
    await vi.waitFor(() => expect(onFinish).toHaveBeenCalledWith('execution-1', undefined, true));
    expect(signal?.aborted).toBe(true);
    sandbox.unmount();
    container.remove();
  });

  it('未指定超时时间时不为宿主 API 设置默认计时器', () => {
    const { api } = createHostApi();
    const sandbox = new MiniAppSandbox(api);
    const container = document.createElement('div');
    document.body.append(container);
    sandbox.mount(container, '<!doctype html><html><body></body></html>');
    const frame = container.querySelector('iframe')!;
    expect(frame.srcdoc).toContain('const timer = timeoutMs === undefined ? undefined : window.setTimeout');
    expect(frame.srcdoc).not.toContain('120000');
    expect(frame.srcdoc).not.toContain('24 * 60 * 60 * 1000');
    sandbox.unmount();
    container.remove();
  });

  it('llm.execute 可以为单次调用显式指定超时', async () => {
    const { api, execute } = createHostApi();
    const sandbox = new MiniAppSandbox(api);
    const container = document.createElement('div');
    document.body.append(container);
    sandbox.mount(container, '<!doctype html><html><body></body></html>');
    const frame = container.querySelector('iframe')!;
    expect(frame.srcdoc).toContain('timeoutMs: settings.timeoutMs');
    await sendLLMRequest(frame, undefined, 600000);
    await vi.waitFor(() => expect(execute).toHaveBeenCalledWith(
      { prompt: '请回答' },
      expect.objectContaining({ timeoutMs: 600000, onEvent: expect.any(Function) }),
    ));
    sandbox.unmount();
    container.remove();
  });

  it('showProgress=false 隐藏宿主弹层，但保留模型事件订阅和执行', async () => {
    const { api, execute } = createHostApi();
    const onStart = vi.fn();
    const onEvent = vi.fn();
    const onFinish = vi.fn();
    const sandbox = new MiniAppSandbox(api, onStart, onEvent, onFinish);
    const container = document.createElement('div');
    document.body.append(container);
    sandbox.mount(container, '<!doctype html><html><body></body></html>');
    const frame = container.querySelector('iframe')!;
    await sendLLMRequest(frame, false);
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    expect(execute).toHaveBeenCalledWith(
      { prompt: '请回答' },
      expect.objectContaining({ showProgress: false, onEvent: expect.any(Function) }),
    );
    expect(onStart).not.toHaveBeenCalled();
    expect(onEvent).not.toHaveBeenCalled();
    expect(onFinish).not.toHaveBeenCalled();
    sandbox.unmount();
    container.remove();
  });
  it('将 P2P 创建、消息、文件和断开请求路由到宿主', async () => {
    const { api } = createHostApi();
    const sandbox = new MiniAppSandbox(api);
    const container = document.createElement('div');
    document.body.append(container);
    sandbox.mount(container, '<!doctype html><html><body></body></html>');
    const frame = container.querySelector('iframe')!;
    expect(frame.srcdoc).toContain("p2p: Object.freeze({");
    expect(frame.srcdoc).toContain("sendFile: (sessionId, file, name) => sendRequest('p2p.file.send'");
    const send = (payload: Record<string, unknown>) => window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      data: { channel: 'weiqi-mini-app:request', payload },
    }));

    send({ id: 'p2p-create', type: 'p2p.create', roomId: 'a1b2' });
    await vi.waitFor(() => expect(api.p2p.create).toHaveBeenCalledWith('a1b2'));
    send({ id: 'p2p-join', type: 'p2p.join', roomId: 'ROOM123', secret: 'secret-123' });
    await vi.waitFor(() => expect(api.p2p.join).toHaveBeenCalledWith('ROOM123', 'secret-123'));
    send({ id: 'p2p-message', type: 'p2p.message.send', sessionId: 'session-1', text: '你好' });
    await vi.waitFor(() => expect(api.p2p.sendMessage).toHaveBeenCalledWith('session-1', '你好'));
    const file = new Blob(['hello'], { type: 'text/plain' });
    send({ id: 'p2p-file', type: 'p2p.file.send', sessionId: 'session-1', name: 'hello.txt', file });
    await vi.waitFor(() => expect(api.p2p.sendFile).toHaveBeenCalledWith('session-1', file, 'hello.txt'));
    send({ id: 'p2p-audio-send', type: 'p2p.audio.send', sessionId: 'session-1', recordId: 'record-1' });
    await vi.waitFor(() => expect(api.p2p.sendAudio).toHaveBeenCalledWith('session-1', 'record-1'));
    send({ id: 'p2p-pause', type: 'p2p.file.pause', sessionId: 'session-1', transferId: 'transfer-1' });
    await vi.waitFor(() => expect(api.p2p.pauseFile).toHaveBeenCalledWith('session-1', 'transfer-1'));
    send({ id: 'p2p-resume', type: 'p2p.file.resume', sessionId: 'session-1', transferId: 'transfer-1' });
    await vi.waitFor(() => expect(api.p2p.resumeFile).toHaveBeenCalledWith('session-1', 'transfer-1'));
    send({ id: 'p2p-cancel', type: 'p2p.file.cancel', sessionId: 'session-1', transferId: 'transfer-1' });
    await vi.waitFor(() => expect(api.p2p.cancelFile).toHaveBeenCalledWith('session-1', 'transfer-1'));
    send({ id: 'p2p-download', type: 'p2p.file.download', fileId: 'file-1' });
    await vi.waitFor(() => expect(api.p2p.download).toHaveBeenCalledWith('file-1'));
    send({ id: 'p2p-open-file', type: 'p2p.file.open', filename: 'report.pdf', mimeType: 'application/pdf' });
    await vi.waitFor(() => expect(api.p2p.openFile).toHaveBeenCalledWith('report.pdf', 'application/pdf'));
    send({ id: 'audio-open', type: 'audio.open', recordId: 'record-1', filename: 'voice.webm' });
    await vi.waitFor(() => expect(api.audio.open).toHaveBeenCalledWith('record-1', 'voice.webm'));
    send({ id: 'p2p-disconnect', type: 'p2p.disconnect', sessionId: 'session-1' });
    await vi.waitFor(() => expect(api.p2p.disconnect).toHaveBeenCalledWith('session-1'));
    sandbox.unmount();
    container.remove();
  });


  it('routes experimental neural inference requests through the host bridge', async () => {
    const { api } = createHostApi();
    const sandbox = new MiniAppSandbox(api);
    const container = document.createElement('div');
    document.body.append(container);
    sandbox.mount(container, '<!doctype html><html><body></body></html>');
    const frame = container.querySelector('iframe')!;
    expect(frame.srcdoc).toContain("analyze: (problem) => sendRequest('plm.analyze'");
    expect(frame.srcdoc).toContain("openModelDialog: () => sendRequest('plm.open-model-dialog'");
    const send = (payload: Record<string, unknown>) => window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      data: { channel: 'weiqi-mini-app:request', payload },
    }));
    send({ id: 'plm-status', type: 'plm.status' });
    await vi.waitFor(() => expect(api.plm.status).toHaveBeenCalledTimes(1));
    const problem = {
      problemId: 'p-1', boardSize: 9, nextPlayer: 'black',
      stones: [], variations: [],
    };
    send({ id: 'plm-analyze', type: 'plm.analyze', problem });
    await vi.waitFor(() => expect(api.plm.analyze).toHaveBeenCalledWith(problem));
    send({ id: 'plm-dialog', type: 'plm.open-model-dialog' });
    await vi.waitFor(() => expect(api.plm.openModelDialog).toHaveBeenCalledTimes(1));
    sandbox.unmount();
    container.remove();
  });

  it('将说题预测和二元反馈提交请求路由到宿主 GitHub 接口', async () => {
    const { api } = createHostApi();
    const sandbox = new MiniAppSandbox(api);
    const container = document.createElement('div');
    document.body.append(container);
    sandbox.mount(container, '<!doctype html><html><body></body></html>');
    const frame = container.querySelector('iframe')!;
    expect(frame.srcdoc).toContain("savePrediction: (record) => sendRequest('github.prediction.save'");
    expect(frame.srcdoc).toContain("saveFeedback: (record) => sendRequest('github.feedback.save'");
    const send = (payload: Record<string, unknown>) => window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      data: { channel: 'weiqi-mini-app:request', payload },
    }));

    send({ id: 'github-status', type: 'github.status' });
    await vi.waitFor(() => expect(api.github.status).toHaveBeenCalledTimes(1));
    const prediction = { schemaVersion: '1.0.0', recordType: 'user-puzzle-prediction', predictionId: 'prediction-12345678' };
    send({ id: 'github-prediction', type: 'github.prediction.save', record: prediction });
    await vi.waitFor(() => expect(api.github.savePrediction).toHaveBeenCalledWith(prediction));
    const feedback = { schemaVersion: '1.0.0', recordType: 'user-puzzle-feedback', feedbackId: 'feedback-12345678' };
    send({ id: 'github-feedback', type: 'github.feedback.save', record: feedback });
    await vi.waitFor(() => expect(api.github.saveFeedback).toHaveBeenCalledWith(feedback));
    sandbox.unmount();
    container.remove();
  });

  it('将 PLM 题目文件写入请求路由到宿主 GitHub 接口', async () => {
    const { api } = createHostApi();
    const sandbox = new MiniAppSandbox(api);
    const container = document.createElement('div');
    document.body.append(container);
    sandbox.mount(container, '<!doctype html><html><body></body></html>');
    const frame = container.querySelector('iframe')!;
    expect(frame.srcdoc).toContain("writeFile: (path, content, sha) => sendRequest('github.file.write'");
    const payload = {
      id: 'github-write',
      type: 'github.file.write',
      path: 'problems/p-1/v1.json',
      content: '{"problemId":"p-1","revision":1}',
      sha: 'a'.repeat(40),
    };
    window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      data: { channel: 'weiqi-mini-app:request', payload },
    }));
    await vi.waitFor(() => expect(api.github.writeFile).toHaveBeenCalledWith(
      payload.path, payload.content, payload.sha,
    ));
    sandbox.unmount();
    container.remove();
  });

  it('将持久化房间状态读写和解散请求路由到宿主', async () => {
    const { api } = createHostApi();
    const sandbox = new MiniAppSandbox(api);
    const container = document.createElement('div');
    document.body.append(container);
    sandbox.mount(container, '<!doctype html><html><body></body></html>');
    const frame = container.querySelector('iframe')!;
    expect(frame.srcdoc).toContain("getRoomState: (roomId) => sendRequest('p2p.room-state.get'");
    const send = (payload: Record<string, unknown>) => window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      data: { channel: 'weiqi-mini-app:request', payload },
    }));

    send({ id: 'room-get', type: 'p2p.room-state.get', roomId: 'a1b2' });
    await vi.waitFor(() => expect(api.p2p.getRoomState).toHaveBeenCalledWith('a1b2'));
    send({ id: 'room-put', type: 'p2p.room-state.put', roomId: 'a1b2', expectedVersion: 1, data: { schemaVersion: 1 } });
    await vi.waitFor(() => expect(api.p2p.putRoomState).toHaveBeenCalledWith('a1b2', 1, { schemaVersion: 1 }));
    send({ id: 'room-delete', type: 'p2p.room-state.delete', roomId: 'a1b2', expectedVersion: 2 });
    await vi.waitFor(() => expect(api.p2p.deleteRoomState).toHaveBeenCalledWith('a1b2', 2));
    sandbox.unmount();
    container.remove();
  });

  it('收集沙箱运行时诊断和宿主 API 调用耗时', async () => {
    const { api } = createHostApi();
    const onDiagnostic = vi.fn();
    const sandbox = new MiniAppSandbox(api, undefined, undefined, undefined, onDiagnostic);
    const container = document.createElement('div');
    document.body.append(container);
    sandbox.mount(container, '<!doctype html><html><body></body></html>');
    const frame = container.querySelector('iframe')!;

    window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      data: {
        channel: 'weiqi-mini-app:diagnostic',
        payload: {
          level: 'error', source: 'runtime', event: 'unhandledrejection',
          message: 'ReferenceError: missingValue is not defined',
        },
      },
    }));
    expect(onDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
      level: 'error', source: 'runtime', event: 'unhandledrejection',
      message: 'ReferenceError: missingValue is not defined',
    }));

    window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      data: {
        channel: 'weiqi-mini-app:request',
        payload: { id: 'storage-1', type: 'storage.get', key: 'settings' },
      },
    }));
    await vi.waitFor(() => expect(onDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
      level: 'info', source: 'api', event: 'api.completed', api: 'storage.get', ok: true,
    })));
    expect(onDiagnostic.mock.calls.some(([entry]) =>
      entry.source === 'api' && typeof entry.durationMs === 'number',
    )).toBe(true);
    sandbox.unmount();
    container.remove();
  });

  it('将录音和历史请求路由到宿主音频控制器', async () => {
    const { api } = createHostApi();
    const sandbox = new MiniAppSandbox(api);
    const container = document.createElement('div');
    document.body.append(container);
    sandbox.mount(container, '<!doctype html><html><body></body></html>');
    const frame = container.querySelector('iframe')!;
    expect(frame.srcdoc).toContain("audio: Object.freeze({");
    expect(frame.srcdoc).toContain("start: () => sendRequest('audio.record.start', {})");
    expect(frame.srcdoc).toContain("list: () => sendRequest('audio.list', {})");
    expect(frame.srcdoc).toContain("rename: (id, name) => sendRequest('audio.rename', { recordId: id, name })");
    expect(frame.srcdoc).toContain("download: (id) => sendRequest('audio.download', { recordId: id })");
    expect(frame.srcdoc).toContain("play: (id) => sendRequest('audio.play', { recordId: id })");
    const send = (payload: Record<string, unknown>) => window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      data: { channel: 'weiqi-mini-app:request', payload },
    }));

    send({ id: 'audio-start', type: 'audio.record.start' });
    await vi.waitFor(() => expect(api.audio.record.start).toHaveBeenCalledTimes(1));
    send({ id: 'audio-list', type: 'audio.list' });
    await vi.waitFor(() => expect(api.audio.list).toHaveBeenCalledTimes(1));
    send({ id: 'audio-rename', type: 'audio.rename', recordId: 'record-1', name: '会议记录' });
    await vi.waitFor(() => expect(api.audio.rename).toHaveBeenCalledWith('record-1', '会议记录'));
    send({ id: 'audio-download', type: 'audio.download', recordId: 'record-1' });
    await vi.waitFor(() => expect(api.audio.download).toHaveBeenCalledWith('record-1'));
    send({ id: 'audio-play', type: 'audio.play', recordId: 'record-1' });
    await vi.waitFor(() => expect(api.audio.play).toHaveBeenCalledWith('record-1'));
    sandbox.unmount();
    container.remove();
  });

  it('通过宿主剪贴板桥接复制文本', async () => {
    const { api } = createHostApi();
    let copiedText = '';
    const execCommand = vi.fn(() => {
      copiedText = (document.activeElement as HTMLTextAreaElement | null)?.value ?? '';
      return true;
    });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
    const sandbox = new MiniAppSandbox(api);
    const container = document.createElement('div');
    document.body.append(container);
    sandbox.mount(container, '<!doctype html><html><body></body></html>');
    const frame = container.querySelector('iframe')!;
    expect(frame.srcdoc).toContain("clipboard: Object.freeze({ writeText: (text) => sendRequest('clipboard.write'");
    window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      data: {
        channel: 'weiqi-mini-app:request',
        payload: { id: 'clipboard-1', type: 'clipboard.write', text: 'a1b2' },
      },
    }));
    await vi.waitFor(() => expect(execCommand).toHaveBeenCalledWith('copy'));
    expect(document.querySelector('textarea')).toBeNull();

    const longText = '通信小程序长消息内容。'.repeat(500);
    window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      data: {
        channel: 'weiqi-mini-app:request',
        payload: { id: 'clipboard-long', type: 'clipboard.write', text: longText },
      },
    }));
    await vi.waitFor(() => expect(execCommand).toHaveBeenCalledTimes(2));
    expect(copiedText).toBe(longText);
    expect(copiedText.length).toBeGreaterThan(1000);
    sandbox.unmount();
    container.remove();
    delete (document as Document & { execCommand?: (command: string) => boolean }).execCommand;
  });

  it('在宿主与小程序沙箱之间往返传输 PDF 原始字节', async () => {
    const pdfBytes = new TextEncoder().encode('%PDF-1.7\\nPDF 正文');
    const pdfFile = new File([pdfBytes], 'sample.pdf', { type: 'application/pdf' });
    const { api, execute } = createHostApi();
    api.input.request = vi.fn(async () => ({ text: '', files: [pdfFile], pdfMode: 'text' }));
    const sandbox = new MiniAppSandbox(api);
    const container = document.createElement('div');
    document.body.append(container);
    sandbox.mount(container, '<!doctype html><html><body></body></html>');
    const frame = container.querySelector('iframe')!;
    expect(frame.srcdoc).toContain('bytes: await file.arrayBuffer()');
    expect(frame.srcdoc).toContain('new File([file.bytes]');
    const postMessage = vi.spyOn(frame.contentWindow!, 'postMessage');

    window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      data: { channel: 'weiqi-mini-app:request', payload: { id: 'input-1', type: 'input.request' } },
    }));
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalled());
    const inputResponse = postMessage.mock.calls
      .map(([message]) => message as { channel?: string; payload?: { result?: { files?: Array<{ __weiqiFile?: boolean; bytes?: ArrayBuffer }> } } })
      .find((message) => message.channel === 'weiqi-mini-app:response');
    const transferred = inputResponse?.payload?.result?.files?.[0];
    expect(transferred?.__weiqiFile).toBe(true);
    expect(Array.from(new Uint8Array(transferred!.bytes!))).toEqual(Array.from(pdfBytes));

    const returnedBytes = new frame.contentWindow!.Uint8Array(
      Array.from(new TextEncoder().encode('%PDF-1.7\\n小程序交回的 PDF 正文')),
    ).buffer;
    window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      data: {
        channel: 'weiqi-mini-app:request',
        payload: {
          id: 'llm-pdf-1',
          type: 'llm.execute',
          request: {
            prompt: '读取 PDF',
            files: [{ __weiqiFile: true, name: 'roundtrip.pdf', type: 'application/pdf', bytes: returnedBytes }],
          },
        },
      },
    }));
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    const llmRequest = execute.mock.calls[0]?.[0];
    expect(llmRequest?.files?.[0]).toBeInstanceOf(File);
    expect(llmRequest?.files?.[0]?.name).toBe('roundtrip.pdf');
    expect(Array.from(new Uint8Array(await llmRequest!.files![0]!.arrayBuffer()))).toEqual(Array.from(new Uint8Array(returnedBytes)));
    sandbox.unmount();
    container.remove();
  });

  it('通过 pdf.exportPages 将 PDF 字节与页码传给宿主', async () => {
    const { api } = createHostApi();
    const sandbox = new MiniAppSandbox(api);
    const container = document.createElement('div');
    document.body.append(container);
    sandbox.mount(container, '<!doctype html><html><body></body></html>');
    const frame = container.querySelector('iframe')!;
    const bytes = new frame.contentWindow!.Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]).buffer;
    window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      data: {
        channel: 'weiqi-mini-app:request',
        payload: {
          id: 'pdf-export-1',
          type: 'pdf.exportPages',
          file: { __weiqiFile: true, name: 'input.pdf', type: 'application/pdf', bytes },
          pages: [1, 3],
          filename: '打印版.pdf',
          open: true,
        },
      },
    }));
    await vi.waitFor(() => expect(api.pdf.exportPages).toHaveBeenCalledTimes(1));
    const [file, options] = vi.mocked(api.pdf.exportPages).mock.calls[0]!;
    expect(file).toBeInstanceOf(File);
    expect(file.name).toBe('input.pdf');
    expect(Array.from(new Uint8Array(await file.arrayBuffer()))).toEqual([37, 80, 68, 70, 45, 49, 46, 52]);
    expect(options).toEqual({ pages: [1, 3], filename: '打印版.pdf', open: true });
    sandbox.unmount();
    container.remove();
  });

});
