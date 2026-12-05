import type { ModelToolDefinition } from '../model/IModelGateway';
import type { ToolKit, ToolOutcome } from './ToolLoop';
import { getToolPromptSurface } from '../prompt/ToolPromptBundles';

export interface HelpModule {
  content: string;
  tools?: ModelToolDefinition[];
}

export function createHelpToolKit(modules: Readonly<Record<string, HelpModule>>): ToolKit {
  const moduleNames = Object.keys(modules);
  const surface = getToolPromptSurface('tool.help', 'model', { modules: moduleNames.join('、') });
  const templates = surface.templates!;
  const helpTool: ModelToolDefinition = {
    name: 'help',
    description: surface.description,
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        module: { type: 'string', enum: moduleNames, description: surface.parameters['module'] },
      },
      required: ['module'],
    },
  };
  return {
    tools: [helpTool],
    executors: {
      help: async (argsJson): Promise<ToolOutcome> => {
        let args: unknown;
        try { args = JSON.parse(argsJson); } catch { throw new Error(templates['invalidJson']!); }
        if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error(templates['invalidObject']!);
        const module = (args as Record<string, unknown>)['module'];
        if (typeof module !== 'string' || !modules[module]) {
          return {
            observation: getToolPromptSurface('tool.help', 'model', { modules: moduleNames.join('、') }).templates!['unknownModule']!,
            ok: false,
            detail: templates['detail']!.replace('{{module}}', String(module ?? '')),
            preparatory: true,
          };
        }
        const selected = modules[module]!;
        const hasTools = Boolean(selected.tools?.length);
        const resultTemplates = getToolPromptSurface('tool.help', 'model', { module }).templates!;
        return {
          observation: `${resultTemplates['resultTitle']!}\n${selected.content}\n\n${hasTools ? templates['toolsOpened']! : templates['toolsUnavailable']!}`,
          ok: true,
          detail: resultTemplates['detail']!,
          preparatory: true,
          ...(selected.tools?.length ? { activateTools: selected.tools } : {}),
        };
      },
    },
  };
}
