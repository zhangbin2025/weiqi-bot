/**
 * ChatPage 的页面级事件委托与卸载清理。
 * 依赖通过窄 getter 注入，避免生命周期层持有整个页面控制器。
 */
import type { ChatUseCase } from '../../../../../../application/chat/ChatUseCase';
import type { KvKit } from '../../../../../../application/skill/kv/KvKit';
import type { createSecretSpecRegistry } from '../../../../../../application/skill/primitives/AuthFetchPrimitives';
import type { PluginSystem } from '../../../../../../application/plugin/PluginSystem';
import type { MemoryPlugin } from '../../../../../../application/memory/MemoryPlugin';
import type { MemorySessionBindingStore } from '../../../../../../infrastructure/memory/MemorySessionBindingStore';
import type { RemoteMcpToolKitProvider } from '../../../../../../infrastructure/mcp/RemoteMcpToolKitProvider';
import { openSecretPromptDialog } from '../SecretPromptDialog';
import { SECRET_PROMPT_SCHEME } from '../../../../../../application/skill/primitives/AuthFetchPrimitives';
import { PREF_ADD_SCHEME, parsePrefAddHref, prefAddUserMessage } from '../PrefLink';

type SecretSpecs = ReturnType<typeof createSecretSpecRegistry>;

export interface ChatPageLifecycleDeps {
  getSecretSpecs: () => SecretSpecs | undefined;
  getKvKit: () => KvKit | undefined;
  getUseCase: () => ChatUseCase;
  getPlugin: () => PluginSystem | undefined;
  getMemoryPlugin: () => MemoryPlugin | undefined;
  getMemoryBindings: () => MemorySessionBindingStore | undefined;
  getRemoteToolKitProvider: () => RemoteMcpToolKitProvider | undefined;
}

export class ChatPageLifecycle {
  constructor(private readonly deps: ChatPageLifecycleDeps) {}

  /**
   * 凭据链接使用 document 事件委托，覆盖异步渲染和历史消息恢复后的链接。
   * 保存成功后回灌正常用户消息，让下一轮请求重新执行原工具。
   */
  bindSecretPromptLinks(): void {
    document.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      const link = target?.closest<HTMLAnchorElement>('a[href^="secret-prompt:"]');
      if (!link) return;
      event.preventDefault();
      const key = link.getAttribute('href')?.slice(SECRET_PROMPT_SCHEME.length) ?? '';
      const spec = this.deps.getSecretSpecs()?.get(key);
      const kvKit = this.deps.getKvKit();
      if (!spec || !kvKit) return;
      openSecretPromptDialog(kvKit.service, spec, () => {
        void this.deps.getUseCase().send('凭据已配置好，请继续刚才的请求。');
      });
    });
  }

  /** 本地偏好链接只回灌用户消息，实际读写仍由 LLM 通过技能工具完成。 */
  bindPrefLinks(): void {
    document.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      const href = target?.closest<HTMLAnchorElement>(
        `a[href^="${PREF_ADD_SCHEME}"]`,
      )?.getAttribute('href') ?? null;
      if (!href) return;
      event.preventDefault();
      const parsed = parsePrefAddHref(href);
      if (!parsed) return;
      void this.deps.getUseCase().send(prefAddUserMessage(parsed));
    });
  }

  /** 页面真正卸载时释放插件与记忆资源；进入 bfcache 时保留实例。 */
  bindLifecycle(): void {
    window.addEventListener('pagehide', (event) => {
      if (event.persisted) return;
      void this.deps.getPlugin()?.dispose().catch(() => { /* 卸载阶段不抛 */ });
      void this.deps.getMemoryPlugin()?.dispose().catch(() => { /* 卸载阶段不抛 */ });
      void this.deps.getMemoryBindings()?.dispose().catch(() => { /* 卸载阶段不抛 */ });
      void this.deps.getRemoteToolKitProvider()?.dispose().catch(() => { /* 卸载阶段不抛 */ });
    });
  }
}
