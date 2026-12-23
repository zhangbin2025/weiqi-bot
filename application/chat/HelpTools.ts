import type { ModelToolDefinition } from '../model/IModelGateway';
import type { ToolKit, ToolOutcome } from './ToolLoop';
import { getToolPromptSurface } from '../prompt/ToolPromptBundles';

export interface HelpModule {
  /** 模块在 help 入口中的用途简介，供模型选择模块时直接理解。 */
  description?: string;
  content: string | (() => Promise<string>);
  tools?: ModelToolDefinition[];
}

const DEFAULT_MODULE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  web: '搜索和读取公开网页内容，获取网络资料。',
  files: '读取、解析和处理用户提供的文件及图片、PDF 等媒体。',
  output: '生成 HTML、Markdown、JSON、CSV 等文件，并作为附件交付。',
  kv: '在宿主授权的数据域中读写、查询和管理本地结构化数据。',
  display: '在聊天界面展示结构化内容，或生成站内页面导航链接。',
  memory: '读取、补充或管理可复用的记忆与项目知识。',
  task: '创建和维护明确要求的任务计划，跟踪执行步骤。',
  skill: '创建、修改和管理可复用技能及其执行流程。',
  plugin: '查看、调试、创建和管理插件，扩展宿主能力。',
  miniapp: '创建、调试和管理可交互的小程序。',
  capture: '采集和读取浏览器页面中的动态内容。',
  'local-resources': '查看本地已有的技能、插件和小程序资源。',
};

export function createHelpToolKit(modules: Readonly<Record<string, HelpModule>>): ToolKit {
  const moduleNames = Object.keys(modules);
  const moduleDescriptions = moduleNames.map((name) =>
    `${name}：${modules[name]?.description ?? DEFAULT_MODULE_DESCRIPTIONS[name] ?? `查看和使用 ${name} 模块提供的专用能力。`}`,
  ).join('；');
  const surface = getToolPromptSurface('tool.help', 'model', { modules: moduleDescriptions });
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
        const content = typeof selected.content === 'function' ? await selected.content() : selected.content;
        const hasTools = Boolean(selected.tools?.length);
        const resultTemplates = getToolPromptSurface('tool.help', 'model', { module }).templates!;
        return {
          observation: `${resultTemplates['resultTitle']!}\n${content}\n\n${hasTools ? templates['toolsOpened']! : templates['toolsUnavailable']!}`,
          ok: true,
          detail: resultTemplates['detail']!,
          preparatory: true,
          ...(selected.tools?.length ? { activateTools: selected.tools } : {}),
        };
      },
    },
  };
}
