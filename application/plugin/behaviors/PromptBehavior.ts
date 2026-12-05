import { getPromptEntries, getPromptText } from '../../prompt/PromptManager';
import type { ContractCheck } from '../../../domain/plugin/types';
import { PROMPT_POINT_ID } from '../../../domain/plugin/types';
import { describeToolPromptContracts, isToolPromptBundleId, validateToolPromptBundle } from '../../prompt/ToolPromptContract';
import type {
  ExtensionPointBehavior, ExtensionPointTrialCase, ExtensionPointTrialContext,
  TrialCaseBuildResult,
} from '../../../domain/plugin/ExtensionPointBehavior';

const PROMPT_BEHAVIOR_ID = 'plugin.prompt.behavior';

interface PromptBehaviorCopy {
  label: string;
  resultLabel: string;
  revisionResultLabel: string;
  pointIdDescription: string;
  contractLines: string;
  trialLabel: string;
  trialScope: string;
  contractHint: string;
  formatResult: string;
  emptyResult: string;
  invalidObject: string;
  emptyMap: string;
  invalidEntry: string;
  contractFallback: string;
  unknownId: string;
}

function parseBehaviorCopy(content: string): PromptBehaviorCopy | undefined {
  try {
    const value = JSON.parse(content) as Record<string, unknown>;
    const keys: (keyof PromptBehaviorCopy)[] = [
      'label', 'resultLabel', 'revisionResultLabel', 'pointIdDescription', 'contractLines',
      'trialLabel', 'trialScope', 'contractHint', 'formatResult', 'emptyResult', 'invalidObject',
      'emptyMap', 'invalidEntry', 'contractFallback', 'unknownId',
    ];
    return keys.every((key) => typeof value?.[key] === 'string')
      ? value as unknown as PromptBehaviorCopy
      : undefined;
  } catch {
    return undefined;
  }
}

function getBehaviorCopy(): PromptBehaviorCopy {
  const copy = parseBehaviorCopy(getPromptText(PROMPT_BEHAVIOR_ID));
  if (!copy) throw new Error(`提示词配置 ${PROMPT_BEHAVIOR_ID} 格式无效`);
  return copy;
}

function renderCopy(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (token, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : token,
  );
}

/** 提示词插件的模型可见说明统一存放在 bootstrap-prompts.json。 */
function validatePromptMap(output: unknown): ContractCheck {
  if (!output || typeof output !== 'object' || Array.isArray(output)) {
    return { entryFound: false, outputIsArray: false, missingFields: ['invalid-object'] };
  }
  const entries = Object.entries(output as Record<string, unknown>);
  if (entries.length === 0) {
    return { entryFound: false, outputIsArray: false, missingFields: ['empty-map'] };
  }
  const knownIds = new Set(getPromptEntries().map((entry) => entry.id));
  const invalid: string[] = [];
  for (const [id, value] of entries) {
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(id) || !knownIds.has(id)) {
      invalid.push(`unknown-id:${id}`);
    } else if (id === PROMPT_BEHAVIOR_ID) {
      if (typeof value !== 'string' || !parseBehaviorCopy(value)) invalid.push(`invalid-entry:${id}`);
    } else if (isToolPromptBundleId(id)) {
      invalid.push(...validateToolPromptBundle(id, value).map(() => `invalid-entry:${id}`));
    } else if (typeof value !== 'string' || !value.trim()) {
      invalid.push(`invalid-entry:${id}`);
    }
  }
  return { entryFound: invalid.length === 0, outputIsArray: false, missingFields: [...new Set(invalid)] };
}

export const promptBehavior: ExtensionPointBehavior = {
  pointId: PROMPT_POINT_ID,
  get label() { return getBehaviorCopy().label; },
  get resultLabel() { return getBehaviorCopy().resultLabel; },
  get revisionResultLabel() { return getBehaviorCopy().revisionResultLabel; },
  get contractLines() {
    return getBehaviorCopy().contractLines + '\n\n宿主当前公布的稳定工具提示词接口：\n' + describeToolPromptContracts();
  },
  supportsApplySelection: false,
  get pointIdDescription() { return getBehaviorCopy().pointIdDescription; },
  buildTrialCases(_ctx: ExtensionPointTrialContext): TrialCaseBuildResult {
    const sample: ExtensionPointTrialCase = { input: {}, label: getBehaviorCopy().trialLabel };
    return { ok: true, cases: [sample], usedCustomInput: false };
  },
  validateOutput: validatePromptMap,
  contractHint(check: ContractCheck): string {
    const copy = getBehaviorCopy();
    const issues = check.missingFields.map((item) => {
      if (item.startsWith('invalid-entry:')) {
        return renderCopy(copy.invalidEntry, { id: item.slice('invalid-entry:'.length) });
      }
      if (item.startsWith('unknown-id:')) {
        return renderCopy(copy.unknownId, { id: item.slice('unknown-id:'.length) });
      }
      if (item === 'invalid-object') return copy.invalidObject;
      if (item === 'empty-map') return copy.emptyMap;
      return item;
    }).join('、') || copy.contractFallback;
    return renderCopy(copy.contractHint, { issues });
  },
  formatResult(outputs: readonly unknown[]): string {
    const value = outputs[0];
    const copy = getBehaviorCopy();
    if (!value || typeof value !== 'object' || Array.isArray(value)) return copy.emptyResult;
    return renderCopy(copy.formatResult, {
      count: Object.keys(value).length,
      ids: Object.keys(value).join('、'),
    });
  },
  trialScopeLabel: () => getBehaviorCopy().trialScope,
};
