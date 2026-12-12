import type { IMessageRenderer } from '../assistant/IMessageRenderer';

export interface ChatStreamingOutput {
  readonly isStarted: boolean;
  readonly text: string;
  onText: ((delta: string) => void) | undefined;
  onTextReset(): void;
  markFinished(): void;
}

/** 管理单轮模型文本的实时气泡与增量内容；不负责历史写入或最终消息定稿。 */
export function createChatStreamingOutput(
  renderer: IMessageRenderer,
  isTurnActive: () => boolean,
): ChatStreamingOutput {
  let started = false;
  let streamedText = '';
  const canStream = Boolean(
    renderer.beginStreamingMessage
    && renderer.appendStreamingMessage
    && renderer.finishStreamingMessage,
  );

  const onText = canStream
    ? (delta: string): void => {
        if (!delta || !isTurnActive()) return;
        if (!started) {
          renderer.hideTyping();
          try { started = renderer.beginStreamingMessage?.() === true; } catch { started = false; }
          if (!started) {
            renderer.showTyping();
            return;
          }
        }
        streamedText += delta;
        try { renderer.appendStreamingMessage?.(delta); } catch { /* 纯展示回调不能中断模型 */ }
      }
    : undefined;

  return {
    get isStarted() { return started; },
    get text() { return streamedText; },
    onText,
    onTextReset: () => {
      if (!isTurnActive() || !started) return;
      try { renderer.resetStreamingMessage?.(); } catch { /* ignore */ }
      started = false;
      streamedText = '';
      renderer.showTyping();
    },
    markFinished: () => { started = false; },
  };
}
