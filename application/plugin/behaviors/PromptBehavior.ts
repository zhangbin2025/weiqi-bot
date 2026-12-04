import { getPromptEntries, getPromptText, renderPromptText } from '../../prompt/PromptManager';
import type { ContractCheck } from '../../../domain/plugin/types';
import { PROMPT_POINT_ID } from '../../../domain/plugin/types';
import type {
  ExtensionPointBehavior, ExtensionPointTrialCase, ExtensionPointTrialContext,
  TrialCaseBuildResult,
} from '../../../domain/plugin/ExtensionPointBehavior';

/** 提示词插件的模型可见说明统一存放在 bootstrap-prompts.json。 */
function validatePromptMap(output: unknown): ContractCheck {
  if (!output || typeof output !== 'object' || Array.isArray(output)) {
    return { entryFound: false, outputIsArray: false, missingFields: ['plugin.prompt.invalid-object'] };
  }
  const entries = Object.entries(output as Record<string, unknown>);
  if (entries.length === 0) {
    return { entryFound: false, outputIsArray: false, missingFields: ['plugin.prompt.empty-map'] };
  }
  const knownIds = new Set(getPromptEntries().map((entry) => entry.id));
  const invalid = entries.filter(([id, content]) =>
    !/^[a-z0-9][a-z0-9._-]*$/.test(id) || !knownIds.has(id) || typeof content !== 'string' || !content.trim());
  return {
    entryFound: invalid.length === 0,
    outputIsArray: false,
    missingFields: invalid.map(([id]) => knownIds.has(id)
      ? `plugin.prompt.invalid-entry:${id}`
      : `plugin.prompt.unknown-id:${id}`),
  };
}

export const promptBehavior: ExtensionPointBehavior = {
  pointId: PROMPT_POINT_ID,
  get label() { return getPromptText('plugin.prompt.label'); },
  get resultLabel() { return getPromptText('plugin.prompt.result-label'); },
  get revisionResultLabel() { return getPromptText('plugin.prompt.revision-result-label'); },
  get contractLines() { return getPromptText('plugin.prompt.contract-lines'); },
  supportsApplySelection: false,
  get pointIdDescription() { return getPromptText('plugin.prompt.point-id-description'); },
  buildTrialCases(_ctx: ExtensionPointTrialContext): TrialCaseBuildResult {
    const sample: ExtensionPointTrialCase = { input: {}, label: getPromptText('plugin.prompt.trial-label') };
    return { ok: true, cases: [sample], usedCustomInput: false };
  },
  validateOutput: validatePromptMap,
  contractHint(check: ContractCheck): string {
    const issues = check.missingFields.map((item) => {
      if (item.startsWith('plugin.prompt.invalid-entry:')) {
        return renderPromptText('plugin.prompt.invalid-entry', { id: item.slice('plugin.prompt.invalid-entry:'.length) });
      }
      if (item.startsWith('plugin.prompt.unknown-id:')) {
        return renderPromptText('plugin.prompt.unknown-id', { id: item.slice('plugin.prompt.unknown-id:'.length) });
      }
      return getPromptText(item);
    }).join('、') || getPromptText('plugin.prompt.contract-fallback');
    return renderPromptText('plugin.prompt.contract-hint', { issues });
  },
  formatResult(outputs: readonly unknown[]): string {
    const value = outputs[0];
    if (!value || typeof value !== 'object' || Array.isArray(value)) return getPromptText('plugin.prompt.empty-result');
    return renderPromptText('plugin.prompt.format-result', {
      count: Object.keys(value).length,
      ids: Object.keys(value).join('、'),
    });
  },
  trialScopeLabel: () => getPromptText('plugin.prompt.trial-scope'),
};
