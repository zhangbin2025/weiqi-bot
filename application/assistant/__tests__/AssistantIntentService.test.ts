import { describe, expect, it, vi } from 'vitest';
import { AssistantIntentService } from '../AssistantIntentService';
import type { AssistantMessageService } from '../AssistantMessageService';
import type { IMessageRenderer } from '../IMessageRenderer';
import type { IJumpDecision } from '../IJumpDecision';
import type { ISessionService } from '../../../services/session/ISessionService';

function makeMessages() {
  return {
    renderAndStoreMessage: vi.fn().mockResolvedValue(undefined),
  } as unknown as AssistantMessageService & {
    renderAndStoreMessage: ReturnType<typeof vi.fn>;
  };
}

function makeRenderer() {
  return {
    showCountdownJump: vi.fn(),
  } as unknown as IMessageRenderer & {
    showCountdownJump: ReturnType<typeof vi.fn>;
  };
}

function makeJumpDecision() {
  return {
    buildJumpUrl: vi.fn().mockReturnValue('../player/index.html?player=%E6%9F%AF%E6%B4%81'),
  } as unknown as IJumpDecision & {
    buildJumpUrl: ReturnType<typeof vi.fn>;
  };
}

describe('AssistantIntentService', () => {
  it('展示泛化词候选并保持原有 quickSend 链接格式', async () => {
    const messages = makeMessages();
    const service = new AssistantIntentService(messages, makeRenderer(), makeJumpDecision());

    await service.handleKeywordCandidates(['柯洁', '申真谞']);

    expect(messages.renderAndStoreMessage).toHaveBeenCalledWith(
      expect.stringContaining("quickSend('柯洁')"),
      false,
    );
    expect(messages.renderAndStoreMessage.mock.calls[0]![0]).toContain("2. 申真谞");
  });

  it('候选意图使用跳转决策构建链接，并保留原始实体写入消息', async () => {
    const messages = makeMessages();
    const jumpDecision = makeJumpDecision();
    const service = new AssistantIntentService(messages, makeRenderer(), jumpDecision);

    await service.handleAlternatives('query_player', { player: '柯洁' }, [
      { intent: 'analyze_opponent', confidence: 0.72 },
    ]);

    expect(jumpDecision.buildJumpUrl).toHaveBeenCalledTimes(2);
    expect(jumpDecision.buildJumpUrl).toHaveBeenCalledWith(
      'query_player',
      { player: '柯洁' },
      expect.objectContaining({ name: '查询棋手' }),
    );
    expect(messages.renderAndStoreMessage).toHaveBeenCalledWith(
      expect.stringContaining('intent-option-link'),
      false,
      { intent: 'query_player', entities: { player: '柯洁' } },
    );
  });

  it('有 SGF 时通过 replay session 传递，并按决策生成动作消息和倒计时', async () => {
    const messages = makeMessages();
    const renderer = makeRenderer();
    const jumpDecision = makeJumpDecision();
    const sessionService = {
      create: vi.fn().mockResolvedValue('session-1'),
    } as unknown as ISessionService & { create: ReturnType<typeof vi.fn> };
    const service = new AssistantIntentService(messages, renderer, jumpDecision, sessionService);

    await service.handleIntent(
      'start_review',
      { sgf: '(;SZ[19])', player: '柯洁' },
      { name: '复盘分析', path: '../review/index.html', params: ['sessionId'] },
      { shouldJump: true, countdown: 3, showAlternatives: false },
    );

    expect(sessionService.create).toHaveBeenCalledWith('replay', { sgf: '(;SZ[19])' });
    expect(jumpDecision.buildJumpUrl).toHaveBeenCalledWith(
      'start_review',
      { player: '柯洁', sessionId: 'session-1' },
      expect.objectContaining({ name: '复盘分析' }),
    );
    expect(messages.renderAndStoreMessage).toHaveBeenCalledWith(
      expect.stringContaining('好的!我将为您打开复盘分析'),
      false,
      expect.objectContaining({
        intent: 'start_review',
        actionUrl: '../player/index.html?player=%E6%9F%AF%E6%B4%81',
        actionText: '自动执行 → 复盘分析',
      }),
    );
    expect(renderer.showCountdownJump).toHaveBeenCalledWith(
      '../player/index.html?player=%E6%9F%AF%E6%B4%81',
      3,
      expect.any(Function),
    );
  });

  it('不自动跳转时显示前往动作且不启动倒计时', async () => {
    const messages = makeMessages();
    const renderer = makeRenderer();
    const service = new AssistantIntentService(messages, renderer, makeJumpDecision());

    await service.handleIntent(
      'query_player',
      { player: '柯洁' },
      { name: '查询棋手', path: '../player/index.html', params: ['player'] },
      { shouldJump: false, countdown: 3, showAlternatives: false },
    );

    expect(messages.renderAndStoreMessage.mock.calls[0]![2]).toMatchObject({
      actionText: '前往 查询棋手',
    });
    expect(renderer.showCountdownJump).not.toHaveBeenCalled();
  });
});
