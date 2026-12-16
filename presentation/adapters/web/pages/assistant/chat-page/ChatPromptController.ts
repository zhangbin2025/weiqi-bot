/**
 * ChatPage 的提示词目录与用户提示词插件刷新。
 */
import type { PromptManager, PromptEntry } from '../../../../../../application/prompt/PromptManager';
import { applyEnabledPromptPlugins } from '../../../../../../application/prompt/PromptPluginService';
import { PromptAssetSyncService } from '../../../../../../services/prompt-catalog/PromptAssetSyncService';
import { refreshConversationPrompts } from '../../../../../../application/chat/ConversationPrompt';
import { refreshBrowserCapturePrompt } from '../../../../../../application/chat/BrowserCapture';
import promptBootstrap from '../../../../../../application/prompt/bootstrap-prompts.json';
import type { PluginSystem } from '../../../../../../application/plugin/PluginSystem';
import type { WebDialog } from '../../../components/Dialog';

export interface ChatPromptControllerDeps {
  getPromptManager: () => PromptManager | undefined;
  getPlugin: () => PluginSystem | undefined;
  dialog: WebDialog;
  closeMenu: () => void;
  copyPluginText: (text: string, button: HTMLButtonElement) => void | Promise<void>;
}

export class ChatPromptController {
  private readonly assetSync = new PromptAssetSyncService();

  constructor(private readonly deps: ChatPromptControllerDeps) {}

  async reloadPromptPlugins(): Promise<void> {
    const promptManager = this.deps.getPromptManager();
    if (!promptManager) return;
    await promptManager.initialize(promptBootstrap.prompts.map((prompt) => ({
      ...prompt,
      source: `宿主内置 v${promptBootstrap.version}`,
      version: 1,
      updatedAt: 0,
    } as PromptEntry)));
    try {
      const assets = await this.assetSync.sync(promptManager, true);
      for (const error of assets.errors) console.warn('[prompts] weiqi-assets：', error);
    } catch (error) {
      console.warn('[prompts] 同步在线提示词失败：', error);
    }
    const plugin = this.deps.getPlugin();
    if (!plugin) {
      refreshConversationPrompts();
      refreshBrowserCapturePrompt();
      return;
    }
    try {
      const result = await applyEnabledPromptPlugins(promptManager, plugin.artifacts, plugin.runtime);
      for (const error of result.errors) console.warn('[prompts] 用户提示词插件：', error);
    } catch (error) {
      console.warn('[prompts] 读取用户提示词插件失败：', error);
    }
    refreshConversationPrompts();
    refreshBrowserCapturePrompt();
  }

  // ---------- 提示词列表（只读） ----------

  async showPromptPanel(): Promise<void> {
    this.deps.closeMenu();
    void this.deps.dialog.show({
      type: 'custom',
      title: '提示词目录（只读）',
      content: '<div style="text-align:left;max-width:100%;min-width:0;overflow-x:hidden"><div id="promptPanelBody" style="max-height:60vh;max-width:100%;min-width:0;overflow-y:auto;overflow-x:hidden;box-sizing:border-box"></div></div>',
      buttons: [{ id: 'close', text: '关闭' }],
    });
    const promptDialog = document.querySelector<HTMLElement>('.web-dialog');
    if (promptDialog) {
      promptDialog.style.width = '500px';
      promptDialog.style.maxWidth = 'calc(100vw - 40px)';
      promptDialog.style.boxSizing = 'border-box';
    }
    const body = document.getElementById('promptPanelBody');
    if (!body) return;
    body.replaceChildren();
    body.style.cssText = 'max-height:60vh;max-width:100%;min-width:0;overflow-y:auto;overflow-x:hidden;box-sizing:border-box';

    const entries = [...(this.deps.getPromptManager()?.list() ?? [])].sort((a, b) =>
      (a.module ?? '未分类').localeCompare(b.module ?? '未分类')
      || (a.level ?? 'unknown').localeCompare(b.level ?? 'unknown')
      || a.id.localeCompare(b.id));
    if (entries.length === 0) {
      const empty = document.createElement('p');
      empty.textContent = '暂无可用提示词。';
      body.appendChild(empty);
      return;
    }

    const levelOrder = ['core', 'entry', 'help', 'tool'];
    const levelLabels: Record<string, string> = {
      core: '全局基础', entry: '模块入口', help: '详细帮助', tool: '工具说明', unknown: '未标注等级',
    };
    const policyLabels: Record<string, string> = {
      always: '始终加载', on_demand: '按需加载', contextual: '条件加载',
    };
    const moduleLabels: Record<string, string> = {
      chat: '对话', task: '任务', memory: '记忆', skill: '技能', plugin: '插件',
      browser: '浏览器', remote: '远程访问', web: '网页', intent: '意图识别',
      files: '文件', system: '系统', 'mini-app': '小程序',
    };

    const makeDetails = (label: string, count: number, depth: number): HTMLDetailsElement => {
      const details = document.createElement('details');
      details.open = false;
      details.style.cssText = `border:1px solid #e5e7eb;border-radius:8px;margin:${depth === 0 ? '0 0 9px' : '6px 0'};overflow:hidden;min-width:0`;
      const summary = document.createElement('summary');
      summary.textContent = `${label}（${count}）`;
      summary.style.cssText = `padding:${depth === 0 ? '10px' : '8px 10px'};cursor:pointer;font-size:${depth === 0 ? '14px' : '13px'};font-weight:600;background:${depth === 0 ? '#f7f6fc' : '#fbfbfd'};overflow-wrap:anywhere`;
      details.appendChild(summary);
      const content = document.createElement('div');
      content.style.cssText = `padding:${depth === 0 ? '0 9px 8px' : '0 8px 7px'};min-width:0`;
      details.appendChild(content);
      return details;
    };

    const modules = new Map<string, typeof entries>();
    for (const entry of entries) {
      const key = entry.module || '未分类';
      const group = modules.get(key) ?? [];
      group.push(entry);
      modules.set(key, group);
    }

    for (const [module, moduleEntries] of modules) {
      const moduleLabel = moduleLabels[module] ? `${moduleLabels[module]} · ${module}` : module;
      const moduleDetails = makeDetails(moduleLabel, moduleEntries.length, 0);
      const moduleBody = moduleDetails.lastElementChild as HTMLElement;
      const levels = new Map<string, typeof entries>();
      for (const entry of moduleEntries) {
        const key = entry.level || 'unknown';
        const group = levels.get(key) ?? [];
        group.push(entry);
        levels.set(key, group);
      }
      const orderedLevels = [...levels.entries()].sort(([a], [b]) => {
        const ai = levelOrder.indexOf(a);
        const bi = levelOrder.indexOf(b);
        return (ai < 0 ? levelOrder.length : ai) - (bi < 0 ? levelOrder.length : bi) || a.localeCompare(b);
      });

      for (const [level, levelEntries] of orderedLevels) {
        const levelDetails = makeDetails(levelLabels[level] ?? level, levelEntries.length, 1);
        const levelBody = levelDetails.lastElementChild as HTMLElement;
        for (const entry of levelEntries) {
          const item = document.createElement('details');
          item.style.cssText = 'border-top:1px solid #eee;padding:7px 2px;min-width:0';
          const summary = document.createElement('summary');
          summary.style.cssText = 'cursor:pointer;min-width:0;overflow-wrap:anywhere';
          const name = document.createElement('strong');
          name.textContent = entry.name;
          name.style.cssText = 'font-size:13px;font-weight:600';
          const id = document.createElement('div');
          id.textContent = entry.id;
          id.style.cssText = 'font-size:11px;color:#888;line-height:1.45;overflow-wrap:anywhere;word-break:break-word;margin-top:2px';
          summary.append(name, id);

          const detail = document.createElement('div');
          detail.style.cssText = 'padding:7px 0 2px;min-width:0';
          const meta = document.createElement('div');
          meta.textContent = `加载：${policyLabels[entry.loadPolicy ?? ''] ?? '未标注'} · 来源：${entry.source}`;
          meta.style.cssText = 'font-size:11px;color:#888;line-height:1.45;overflow-wrap:anywhere;margin-bottom:6px';
          const content = document.createElement('pre');
          content.textContent = entry.content;
          content.style.cssText = 'margin:0;padding:9px;border-radius:6px;background:#f7f7fa;font-family:inherit;font-size:12px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;max-width:100%;box-sizing:border-box';
          const actions = document.createElement('div');
          actions.style.cssText = 'display:flex;justify-content:flex-end;margin-top:7px';
          const copyButton = document.createElement('button');
          copyButton.type = 'button';
          copyButton.textContent = '复制提示词';
          copyButton.style.cssText = 'font-size:12px;padding:4px 9px;border:1px solid #d1d5db;border-radius:6px;background:transparent;color:inherit;cursor:pointer';
          copyButton.addEventListener('click', (event) => {
            event.stopPropagation();
            void this.deps.copyPluginText(entry.content, copyButton);
          });
          actions.appendChild(copyButton);
          detail.append(meta, content, actions);
          item.append(summary, detail);
          levelBody.appendChild(item);
        }
        moduleBody.appendChild(levelDetails);
      }
      body.appendChild(moduleDetails);
    }
  }

  // ---------- 插件管理面板（人工确认闸门） ----------

  /**
   * 列出全部工件，提供「查看完整源码 / 复制 / 启停 / 删除」。
   * 动态文本一律 textContent 构造 —— 插件名、id、源码都来自用户/LLM，绝不能拼进 innerHTML。
   */
}
