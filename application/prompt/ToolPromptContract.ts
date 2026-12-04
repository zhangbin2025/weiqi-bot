/** 稳定的工具提示词接口：一个工具作为一个完整覆盖单元。 */
export interface ToolPromptSurface {
  description: string;
  /** 参数名必须与宿主工具 schema 完全一致。 */
  parameters: Record<string, string>;
}

export interface ToolPromptBundle {
  contractVersion: 1;
  model: ToolPromptSurface;
  workflow: ToolPromptSurface;
}

/** 宿主声明接口形状；这不是提示词正文，不随源码行号变化。 */
export const TOOL_PROMPT_CONTRACTS: Readonly<Record<string, readonly string[]>> = {
  'tool.web_fetch': ['url', 'headers', 'storeOnly'],
  'tool.web_cache_read': ['url', 'mode', 'offset', 'length', 'pattern', 'flags', 'skip', 'limit', 'count', 'group', 'unique'],
};

export function validateToolPromptBundle(id: string, value: unknown): string[] {
  const expected = TOOL_PROMPT_CONTRACTS[id];
  if (!expected) return [`未知工具提示词接口：${id}`];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [`${id} 必须是完整提示词包对象`];
  const bundle = value as Partial<ToolPromptBundle>;
  if (bundle.contractVersion !== 1) return [`${id} 的 contractVersion 必须为 1`];
  const errors: string[] = [];
  const rootKeys = Object.keys(value as Record<string, unknown>);
  for (const key of rootKeys) if (!['contractVersion', 'model', 'workflow'].includes(key)) errors.push(`${id}.${key} 不属于接口`);
  for (const surfaceName of ['model', 'workflow'] as const) {
    const surface = bundle[surfaceName];
    if (!surface || typeof surface !== 'object' || Array.isArray(surface)) {
      errors.push(`${id}.${surfaceName} 缺失`);
      continue;
    }
    for (const key of Object.keys(surface)) {
      if (!['description', 'parameters'].includes(key)) errors.push(`${id}.${surfaceName}.${key} 不属于接口`);
    }
    if (typeof surface.description !== 'string' || !surface.description.trim()) {
      errors.push(`${id}.${surfaceName}.description 缺失`);
    }
    const parameters = surface.parameters;
    if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) {
      errors.push(`${id}.${surfaceName}.parameters 缺失`);
      continue;
    }
    const actual = Object.keys(parameters);
    for (const name of expected) {
      if (typeof parameters[name] !== 'string' || !parameters[name].trim()) {
        errors.push(`${id}.${surfaceName}.parameters.${name} 缺失`);
      }
    }
    for (const name of actual) {
      if (!expected.includes(name)) errors.push(`${id}.${surfaceName}.parameters.${name} 不属于接口`);
    }
  }
  return errors;
}

export function isToolPromptBundleId(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(TOOL_PROMPT_CONTRACTS, id);
}
