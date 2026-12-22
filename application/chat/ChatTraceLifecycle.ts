import type { IMessageRenderer, TraceKnowledgeSaveResult } from '../assistant/IMessageRenderer';
import type { PluginTraceStep } from '@domain/plugin/types';

export interface ChatTraceLifecycle {
  onTrace?: ((step: PluginTraceStep) => void) | undefined;
  isRealtime(): boolean;
  markFailed(): void;
  finish(isSessionVisible: boolean, canceled: boolean): void;
}

/** 管理单轮工具过程块：懒创建、步骤追加、失败累计与最终收尾。 */
export function createChatTraceLifecycle(
  renderer: IMessageRenderer,
  title: string,
  isTurnActive: () => boolean,
  onTaskUpgrade: () => void,
  onSaveKnowledge?: () => Promise<TraceKnowledgeSaveResult | string | void>,
): ChatTraceLifecycle {
  let realtime = false;
  let started = false;
  let beginAttempted = false;
  let traceFailed = false;

  const hasRealtimeRenderer = Boolean(renderer.beginPluginTrace && renderer.appendPluginTraceStep);
  const ensureStarted = (): boolean => {
    if (started || beginAttempted || !hasRealtimeRenderer) return started;
    beginAttempted = true;
    try {
      realtime = renderer.beginPluginTrace!(title, onTaskUpgrade, onSaveKnowledge) === true;
      started = realtime;
    } catch { /* 纯展示，吞掉 */ }
    return started;
  };

  const onTrace = hasRealtimeRenderer
    ? (step: PluginTraceStep): void => {
        if (!isTurnActive()) return;
        if (step.phase !== 'observe' && !started) return;
        if (!ensureStarted()) return;
        try {
          if (step.status === 'running') {
            renderer.appendPluginTraceStep!(step);
          } else if (step.phase === 'observe' && renderer.updateLastPluginTraceStep) {
            renderer.updateLastPluginTraceStep(step);
          } else {
            renderer.appendPluginTraceStep!(step);
          }
          if (!step.ok) traceFailed = true;
        } catch { /* ignore */ }
      }
    : undefined;

  return {
    onTrace,
    isRealtime: () => realtime,
    markFailed: () => { traceFailed = true; },
    finish: (isSessionVisible, canceled) => {
      if (!isSessionVisible || !realtime || !started || !renderer.finishPluginTrace) return;
      try {
        if (canceled) renderer.finishPluginTrace(!traceFailed, true);
        else renderer.finishPluginTrace(!traceFailed);
      } catch { /* ignore */ }
    },
  };
}
