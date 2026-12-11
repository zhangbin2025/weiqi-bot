import { buildRemoteMcpBuiltinCard } from './RemoteMcpBuiltinCardBuilder';
import { buildGitHubBuiltinCard } from './GitHubBuiltinCardBuilder';
import type { RemoteMcpToolKitProvider } from '../../../../../../infrastructure/mcp/RemoteMcpToolKitProvider';
import type { GitHubToolKitProvider } from '../../../../../../infrastructure/github/GitHubToolKitProvider';
import type { KvKit } from '../../../../../../application/skill/kv/KvKit';

export interface ChatPageBuiltinPanelDeps {
  kv: KvKit['service'] | undefined;
  remoteProvider: RemoteMcpToolKitProvider | undefined;
  githubProvider: GitHubToolKitProvider | undefined;
  isCurrentSequence(sequence: number): boolean;
  isRemoteAvailable(): boolean;
  refreshRemoteAvailability(updateRoleUi: boolean): Promise<void>;
  buildMemoryCard(): HTMLElement;
}

/** 组装宿主内置插件卡片；具体卡片行为仍由各自 builder 负责。 */
export function buildChatPageBuiltinPanel(
  body: HTMLElement,
  sequence: number,
  deps: ChatPageBuiltinPanelDeps,
): void {
  body.replaceChildren();
  body.appendChild(buildRemoteMcpBuiltinCard({
    kv: deps.kv,
    provider: deps.remoteProvider,
    sequence,
    isCurrentSequence: deps.isCurrentSequence,
    isRemoteAvailable: deps.isRemoteAvailable,
    refreshRemoteAvailability: deps.refreshRemoteAvailability,
  }));
  body.appendChild(buildGitHubBuiltinCard({
    kv: deps.kv,
    provider: deps.githubProvider,
  }));
  body.appendChild(deps.buildMemoryCard());
}
