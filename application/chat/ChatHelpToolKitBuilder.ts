import { getPromptText } from '../prompt/PromptManager';
import { BROWSER_CAPTURE_TOOL, BROWSER_CAPTURE_READ_TOOL, BROWSER_CAPTURE_LIST_TOOL } from './BrowserCapture';
import { WEB_READ_PDF_TOOL, WEB_READ_IMAGE_TOOL } from './WebResourceTools';
import { createHelpToolKit, type HelpModule } from './HelpTools';
import type { ToolKit } from './ToolLoop';

export interface ChatHelpToolKitDeps {
  baseKit: ToolKit;
  taskPlans: ToolKit;
  taskResources: ToolKit;
  sessionMemoryTools: ToolKit | undefined;
  githubKit: ToolKit | undefined;
  restoredToolModules?: readonly string[];
  baseSystemPrompt?: string;
}

/** 合并 help 入口；只有当前会话明确绑定的工具知识才会预先恢复工具。 */
export function buildChatHelpToolKit({
  baseKit,
  taskPlans,
  taskResources,
  sessionMemoryTools,
  githubKit,
  restoredToolModules = [],
  baseSystemPrompt = '',
}: ChatHelpToolKitDeps): ToolKit {
  const webMediaTools = [WEB_READ_PDF_TOOL, WEB_READ_IMAGE_TOOL].filter((tool) =>
    Boolean(baseKit.executors[tool.name]) && !baseKit.tools.some((existing) => existing.name === tool.name));
  const browserTools = [BROWSER_CAPTURE_TOOL, BROWSER_CAPTURE_READ_TOOL, BROWSER_CAPTURE_LIST_TOOL].filter((tool) =>
    Boolean(baseKit.executors[tool.name]) && !baseKit.tools.some((existing) => existing.name === tool.name));

  const modules: Record<string, HelpModule> = {
    task: { content: getPromptText('module.task.help'), tools: [...taskPlans.tools, ...taskResources.tools] },
    memory: { content: getPromptText('module.memory.help'), tools: sessionMemoryTools?.tools ?? [] },
    browser: { content: getPromptText('browser.capture.system'), tools: browserTools },
    ...(githubKit ? { github: { content: getPromptText('module.github.help'), tools: githubKit.tools } } : {}),
    ...(baseKit.helpModules ?? {}),
  };
  const webModule = modules['web'];
  modules['web'] = {
    content: webModule?.content ?? getPromptText('module.web.help'),
    tools: [...new Map([...(webModule?.tools ?? []), ...webMediaTools].map((tool) => [tool.name, tool])).values()],
  };
  const helpKit = createHelpToolKit(modules);
  const restored = [...new Set(restoredToolModules)].filter((id) => Boolean(modules[id]));
  const restoredTools = restored.flatMap((id) => modules[id]?.tools ?? []);
  const tools = [...baseKit.tools, ...helpKit.tools, ...restoredTools]
    .filter((tool, index, all) => all.findIndex((candidate) => candidate.name === tool.name) === index);

  const resolvePrompt = async (value: ToolKit['systemPrompt']): Promise<string> =>
    value === undefined ? baseSystemPrompt : typeof value === 'function' ? value() : value;
  const systemPrompt = restored.length
    ? async (): Promise<string> => {
        const base = await resolvePrompt(baseKit.systemPrompt);
        const help = await Promise.all(restored.map(async (id) => {
          const content = modules[id]!.content;
          return typeof content === 'function' ? content() : content;
        }));
        return [base, ...help].filter((value) => value.trim()).join('\n\n');
      }
    : baseKit.systemPrompt;

  return {
    ...baseKit,
    tools,
    ...(systemPrompt ? { systemPrompt } : {}),
    executors: {
      ...baseKit.executors,
      ...taskPlans.executors,
      ...taskResources.executors,
      ...(sessionMemoryTools?.executors ?? {}),
      ...(githubKit?.executors ?? {}),
      ...helpKit.executors,
    },
  };
}
