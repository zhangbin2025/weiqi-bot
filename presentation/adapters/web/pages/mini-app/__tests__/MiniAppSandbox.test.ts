import { describe, expect, it, vi } from 'vitest';
import { MiniAppSandbox } from '../MiniAppSandbox';
import type { MiniAppHostApi, MiniAppLLMOptions, MiniAppLLMRequest } from '../../../../../../application/mini-app/MiniAppTypes';

function createHostApi() {
  const execute = vi.fn(async (_request: MiniAppLLMRequest, options?: MiniAppLLMOptions) => {
    options?.onEvent?.({ type: 'text', text: '模型输出' });
    return { text: '执行完成' };
  });
  const api = {
    input: { request: vi.fn(async () => null) },
    output: { show: vi.fn(async () => {}) },
    llm: { execute },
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
      play: vi.fn(async () => {}),
      pause: vi.fn(async () => {}),
      resume: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
    },
    get: vi.fn(async () => null),
    set: vi.fn(async () => {}),
    fetch: vi.fn(async () => ({ url: '', status: 200, statusText: 'OK', contentType: 'text/plain', ok: true, text: '' })),
    navigate: vi.fn(async () => {}),
  } as unknown as MiniAppHostApi;
  return { api, execute };
}

async function sendLLMRequest(frame: HTMLIFrameElement, showProgress?: boolean): Promise<void> {
  window.dispatchEvent(new MessageEvent('message', {
    source: frame.contentWindow,
    data: {
      channel: 'weiqi-mini-app:request',
      payload: {
        id: 'execution-1',
        type: 'llm.execute',
        request: { prompt: '请回答' },
        ...(showProgress !== undefined ? { options: { showProgress } } : {}),
      },
    },
  }));
}

describe('MiniAppSandbox execution progress visibility', () => {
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

});
