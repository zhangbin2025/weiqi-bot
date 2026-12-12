import { getPromptText } from '../prompt/PromptManager';
import { BROWSER_CAPTURE_TOOL, BROWSER_CAPTURE_READ_TOOL, BROWSER_CAPTURE_LIST_TOOL } from './BrowserCapture';
import { WEB_READ_PDF_TOOL, WEB_READ_IMAGE_TOOL } from './WebResourceTools';
import { createHelpToolKit } from './HelpTools';
import type { ToolKit } from './ToolLoop';

export interface ChatHelpToolKitDeps {
  baseKit: ToolKit;
  taskPlans: ToolKit;
  taskResources: ToolKit;
  sessionMemoryTools: ToolKit | undefined;
  githubKit: ToolKit | undefined;
}

/** 将按需开放的模块帮助入口合并到本轮工具集，保留基础工具优先级。 */
export function buildChatHelpToolKit({
  baseKit,
  taskPlans,
  taskResources,
  sessionMemoryTools,
  githubKit,
}: ChatHelpToolKitDeps): ToolKit {
  const fileTools = [WEB_READ_PDF_TOOL, WEB_READ_IMAGE_TOOL].filter((tool) =>
    Boolean(baseKit.executors[tool.name]) && !baseKit.tools.some((existing) => existing.name === tool.name));
  const browserTools = [BROWSER_CAPTURE_TOOL, BROWSER_CAPTURE_READ_TOOL, BROWSER_CAPTURE_LIST_TOOL].filter((tool) =>
    Boolean(baseKit.executors[tool.name]) && !baseKit.tools.some((existing) => existing.name === tool.name));

  const helpKit = createHelpToolKit({
    task: {
      content: getPromptText('module.task.help'),
      tools: [...taskPlans.tools, ...taskResources.tools],
    },
    memory: {
      content: getPromptText('module.memory.help'),
      tools: sessionMemoryTools?.tools ?? [],
    },
    files: {
      content: getPromptText('module.files.help'),
      tools: fileTools,
    },
    browser: {
      content: getPromptText('browser.capture.system'),
      tools: browserTools,
    },
    ...(githubKit ? {
      github: {
        content: getPromptText('module.github.help'),
        tools: githubKit.tools,
      },
    } : {}),
    ...(baseKit.helpModules ?? {}),
  });

  return {
    ...baseKit,
    tools: [...baseKit.tools, ...helpKit.tools.filter((tool) => !baseKit.tools.some((item) => item.name === tool.name))],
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
