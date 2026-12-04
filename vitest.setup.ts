/**
 * Vitest setup file
 * Provides Jest compatibility aliases for vitest
 */

import { beforeAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PromptManager, setActivePromptManager, type PromptEntry, type PromptStore } from './application/prompt/PromptManager';
import { refreshConversationPrompts } from './application/chat/ConversationPrompt';
import { refreshBrowserCapturePrompt } from './application/chat/BrowserCapture';


// 静默测试期间的日志输出（使用 spy mock，vitest 不会捕获）
const originalConsole = { ...console };
vi.spyOn(console, 'log').mockImplementation(() => {});
vi.spyOn(console, 'info').mockImplementation(() => {});
vi.spyOn(console, 'warn').mockImplementation(() => {});
vi.spyOn(console, 'error').mockImplementation(() => {});
vi.spyOn(console, 'debug').mockImplementation(() => {});
vi.spyOn(console, 'trace').mockImplementation(() => {});

// 导出原始 console 供需要验证日志的测试使用
export { originalConsole };

// Provide Jest compatibility - map jest to vi
(globalThis as unknown as Record<string, unknown>).jest = vi;

// Jest timer mocks
jest.useFakeTimers = vi.useFakeTimers;
jest.useRealTimers = vi.useRealTimers;
jest.advanceTimersByTime = vi.advanceTimersByTime;
jest.runAllTimers = vi.runAllTimers;
jest.runAllTimersAsync = vi.runAllTimersAsync;
jest.runOnlyPendingTimers = vi.runOnlyPendingTimers;
jest.runOnlyPendingTimersAsync = vi.runOnlyPendingTimersAsync;
jest.advanceTimersToNextTimer = vi.advanceTimersToNextTimer;
jest.advanceTimersToNextTimerAsync = vi.advanceTimersToNextTimerAsync;
jest.getTimerCount = vi.getTimerCount;
jest.setSystemTime = vi.setSystemTimers;
jest.getRealSystemTime = vi.getRealSystemTime;

// Jest mock functions
jest.fn = vi.fn;
jest.spyOn = vi.spyOn;
jest.mock = vi.mock;
jest.unmock = vi.unmock;
jest.doMock = vi.doMock;
jest.dontMock = vi.dontMock;
jest.resetModules = vi.resetModules;
jest.isolateModules = vi.isolateModules;

// Jest mock implementations
jest.clearAllMocks = vi.clearAllMocks;
jest.resetAllMocks = vi.resetAllMocks;
jest.restoreAllMocks = vi.restoreAllMocks;
jest.mocked = vi.mocked;
// 测试直接加载 weiqi-assets 中的提示词资源，与线上应用使用同一份内容。
class TestPromptStore implements PromptStore {
  private readonly entries = new Map<string, PromptEntry>();
  async list() { return [...this.entries.values()]; }
  async put(entry: PromptEntry) { this.entries.set(entry.id, { ...entry }); }
  async remove(id: string) { this.entries.delete(id); }
}

beforeAll(async () => {
  const assetPath = resolve(process.cwd(), '../weiqi-assets/prompts/core/prompt.json');
  const pack = JSON.parse(readFileSync(assetPath, 'utf8')) as {
    id: string; version: number; prompts: Array<{ id: string; name: string; content: string }>;
  };
  const manager = new PromptManager(new TestPromptStore());
  await manager.initialize();
  for (const prompt of pack.prompts) {
    await manager.register({ ...prompt, source: `${pack.id}@${pack.version}` });
  }
  setActivePromptManager(manager);
  refreshConversationPrompts();
  refreshBrowserCapturePrompt();
});
