/**
 * Assistant 意图执行与跳转展示
 * @module application/assistant/AssistantIntentService
 */
import type { IMessageRenderer } from './IMessageRenderer';
import type { IJumpDecision, AlternativeIntent, JumpDecisionResult } from './IJumpDecision';
import type { AssistantMessageService } from './AssistantMessageService';
import type { ISessionService } from '../../services/session/ISessionService';
import { INTENT_CONFIG, type IntentConfig } from '../../domain/intent/intent-config';

export class AssistantIntentService {
  constructor(
    private readonly messageService: AssistantMessageService,
    private readonly messageRenderer: IMessageRenderer,
    private readonly jumpDecision: IJumpDecision,
    private readonly sessionService?: ISessionService,
  ) {}

  async handleKeywordCandidates(candidates: string[]): Promise<void> {
    const linksHtml = candidates
      .map((keyword, index) => `<a href="#" onclick="quickSend('${keyword}'); return false;" class="intent-option-link" data-keyword="${keyword}" style="display: inline-block; margin: 8px 12px 8px 0; color: #667eea; text-decoration: none; font-size: 15px; font-weight: 500;">${index + 1}. ${keyword}</a>`)
      .join('');
    const responseText = `我识别到多个可能的意图,请选择:\n\n${linksHtml}`;
    await this.messageService.renderAndStoreMessage(responseText, false);
    console.info('泛化词候选已显示:', candidates);
  }

  async handleAlternatives(
    intent: string,
    entities: Record<string, any>,
    alternatives: AlternativeIntent[],
  ): Promise<void> {
    const alternativeIntents = alternatives.map(alternative => alternative.intent);
    const allIntents = [intent, ...alternativeIntents];
    const processedEntities = await this.createReplaySessionEntities(entities);
    const linksHtml = allIntents.map((candidateIntent, index) => {
      const config = INTENT_CONFIG[candidateIntent];
      const name = config?.name || candidateIntent;
      const jumpUrl = config
        ? this.jumpDecision.buildJumpUrl(candidateIntent, processedEntities, config)
        : '#';
      return `<a href="${jumpUrl}" class="intent-option-link" data-intent="${candidateIntent}" style="display: inline-block; margin: 8px 12px 8px 0; color: #667eea; text-decoration: none; font-size: 15px; font-weight: 500;">${index + 1}. ${name}</a>`;
    }).join('');
    const responseText = `我识别到多个可能的意图,请选择:\n\n${linksHtml}`;
    await this.messageService.renderAndStoreMessage(responseText, false, { intent, entities });
    console.info('检测到候选意图,已显示链接:', allIntents);
  }

  async handleIntent(
    intent: string,
    entities: Record<string, any>,
    config: IntentConfig,
    decision: JumpDecisionResult,
  ): Promise<void> {
    const processedEntities = await this.createReplaySessionEntities(entities);
    const jumpUrl = this.jumpDecision.buildJumpUrl(intent, processedEntities, config);
    const actionText = decision.shouldJump
      ? `自动执行 → ${config.name}`
      : `前往 ${config.name}`;

    let responseText = `好的!我将为您打开${config.name}`;
    if (Object.keys(entities).length > 0) {
      const displayValues = Object.entries(entities)
        .filter(([key, value]) => {
          if (typeof value === 'string' && (
            value.startsWith('http://') ||
            value.startsWith('https://') ||
            value.startsWith('lib://')
          )) return false;
          if (key === 'text') return false;
          return true;
        })
        .map(([, value]) => (
          typeof value === 'string' && value.length > 20
            ? value.substring(0, 15) + '...'
            : value
        ))
        .filter(value => value);
      if (displayValues.length > 0) {
        responseText += `(${displayValues.join('、')})`;
      }
    }
    responseText += '。';

    await this.messageService.renderAndStoreMessage(responseText, false, {
      intent, entities, actionUrl: jumpUrl, actionText,
    });
    console.info('AI 消息已渲染和保存');

    if (decision.shouldJump && decision.countdown > 0) {
      this.messageRenderer.showCountdownJump(jumpUrl, decision.countdown, () => {
        console.info('用户取消了跳转');
      });
    }
  }

  private async createReplaySessionEntities(
    entities: Record<string, any>,
  ): Promise<Record<string, any>> {
    const processedEntities = { ...entities };
    if (entities['sgf'] && this.sessionService) {
      const sessionId = await this.sessionService.create('replay', { sgf: entities['sgf'] });
      delete processedEntities['sgf'];
      processedEntities['sessionId'] = sessionId;
      console.info('已通过 SessionService 传递 SGF,sessionId:', sessionId);
    }
    return processedEntities;
  }
}
