import { PromptManager, setActivePromptManager, type PromptEntry } from '../../../../../../application/prompt/PromptManager';
import promptBootstrap from '../../../../../../application/prompt/bootstrap-prompts.json';
import { refreshConversationPrompts } from '../../../../../../application/chat/ConversationPrompt';
import { refreshBrowserCapturePrompt } from '../../../../../../application/chat/BrowserCapture';

/** 加载宿主内置提示词并刷新依赖提示词的全局快照。 */
export async function initializeChatPagePrompts(): Promise<PromptManager> {
  const promptManager = new PromptManager();
  await promptManager.initialize(promptBootstrap.prompts.map((prompt) => ({
    ...prompt,
    source: `宿主内置 v${promptBootstrap.version}`,
    version: 1,
    updatedAt: 0,
  } as PromptEntry)));
  setActivePromptManager(promptManager);
  refreshConversationPrompts();
  refreshBrowserCapturePrompt();
  return promptManager;
}
