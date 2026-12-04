import type { ModelToolDefinition } from '../model/IModelGateway';
import { getPromptText } from './PromptManager';
import type { ToolPromptBundle, ToolPromptSurface } from './ToolPromptContract';
import { validateToolPromptBundle } from './ToolPromptContract';

export function getToolPromptBundle(id: string): ToolPromptBundle {
  let value: unknown;
  try {
    value = JSON.parse(getPromptText(id));
  } catch {
    throw new Error(`工具提示词包格式错误：${id}`);
  }
  const errors = validateToolPromptBundle(id, value);
  if (errors.length) throw new Error(errors.join('；'));
  return value as ToolPromptBundle;
}

export function getToolPromptSurface(
  id: string,
  surface: 'model' | 'workflow',
  variables?: Readonly<Record<string, string | number>>,
): ToolPromptSurface {
  const value = getToolPromptBundle(id)[surface];
  if (!value) throw new Error('工具提示词接口未声明调用面：' + id + ' / ' + surface);
  if (!variables) return value;
  const render = (input: string): string => input.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (token, key: string) => {
    if (Object.prototype.hasOwnProperty.call(variables, key)) return String(variables[key]);
    if (key === 'methodHelp' && typeof variables['method'] === 'string') {
      const help = value.templates?.[String(variables['method'])];
      if (typeof help === 'string') return help;
    }
    return token;
  });
  return {
    description: render(value.description),
    parameters: Object.fromEntries(Object.entries(value.parameters).map(([key, description]) => [key, render(description)])),
    ...(value.templates ? { templates: Object.fromEntries(Object.entries(value.templates).map(([key, template]) => [key, render(template)])) } : {}),
  };
}

/** 从同一份工具 schema 派生工作流定义，只替换完整提示词表面，不改参数结构。 */
export function withToolPromptSurface(
  definition: ModelToolDefinition,
  promptId: string,
  surface: 'model' | 'workflow',
): ModelToolDefinition {
  const original = definition.parameters as {
    properties?: Record<string, Record<string, unknown>>;
    [key: string]: unknown;
  };
  const properties = Object.fromEntries(Object.entries(original.properties ?? {}).map(([name, schema]) => [name, {
    ...schema,
    get description() { return getToolPromptSurface(promptId, surface).parameters[name]; },
  }]));
  return {
    ...definition,
    get description() { return getToolPromptSurface(promptId, surface).description; },
    parameters: { ...original, properties },
  } as ModelToolDefinition;
}
