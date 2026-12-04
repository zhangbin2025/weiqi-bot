import { getPromptText } from '@application/prompt/PromptManager';
import { withToolPromptSurface } from '@application/prompt/ToolPromptBundles';
/**
 * 宿主通用 Workflow 原语：web_fetch、web_cache_read、navigate_to 与 display。
 * JSON / regex 是独立的宿主 Workflow 算子，不作为模型工具暴露，也不进入 QuickJS 插件沙箱。
 * @module application/skill/primitives/BasicPrimitives
 *
 * 网络请求复用既有 web_fetch 执行器；display 只负责通用数据展示，业务字段处理交给插件。
 * navigate_to 只生成站内链接文本（宿主不自动跳转），路径做最小合法性校验。
 *
 * 契约前移（2026-11-16 用户实测）：「宿主注入链接、模型绝不写 URL」这条约束
 * 原先只写在 navigateToObservation（工具执行后才回喂），模型在决定 tool_calls
 * 那一刻看不到；引用 navigate_to 的用户自建技能于是会自己拼一个外站网址
 * （实测 https://example.com/play/index.html）。现在把同一条契约写进工具定义
 * 的 description —— 模型注册工具时即读到，内置 / 在线 / 自建技能口径一致。
 * 这不是新规则，只是把既有契约放到正确的时机。
 */

import {
  WEB_FETCH_TOOL, WEB_FETCH_TOOL_NAME, executeWebFetch, type WebFetchToolDeps,
} from '@application/chat/WebFetchTool';
import {
  WEB_CACHE_READ_TOOL, WEB_CACHE_READ_TOOL_NAME, executeWebCacheRead,
} from '@application/chat/WebFetchCache';
import type { ModelToolDefinition } from '@application/model/IModelGateway';
import type { SkillPrimitive, PrimitiveResult } from '@application/skill/SkillTypes';
import {
  buildNavigateToPath, isValidNavigateToPath, sanitizeNavigateToQuery,
  navigateToObservation,
} from './NavigateToPath';
import { createDisplayPrimitive } from './DisplayPrimitive';

/** navigate_to 工具名（与 definition.name 一致） */
export const NAVIGATE_TO_TOOL_NAME = 'navigate_to';

const WEB_FETCH_WORKFLOW_TOOL = withToolPromptSurface(WEB_FETCH_TOOL, 'tool.web_fetch', 'workflow');
const WEB_CACHE_READ_WORKFLOW_TOOL = withToolPromptSurface(WEB_CACHE_READ_TOOL, 'tool.web_cache_read', 'workflow');

/** §7.7：站内绝对路径指路，不自动跳转 */
export const NAVIGATE_TO_TOOL: ModelToolDefinition = {
  name: NAVIGATE_TO_TOOL_NAME,
  get description() { return getPromptText('tool.desc.application.skill.primitives.basicprimitives.array.38'); },
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', get description() { return getPromptText('tool.desc.application.skill.primitives.basicprimitives.46'); } },
      label: { type: 'string', get description() { return getPromptText('tool.desc.application.skill.primitives.basicprimitives.47'); } },
      query: {
        type: 'object',
        get description() { return getPromptText('tool.desc.application.skill.primitives.basicprimitives.array.51'); },
        additionalProperties: { type: 'string' },
      },
    },
    required: ['path', 'label'],
    additionalProperties: false,
  },
};

/**
 * tool 执行结果 → 原语结果：三个必填字段 + 可选宿主注入链接 / 展示块 + 只读准备标记。
 * 阶段二命门修复：透传 value（web_fetch(storeOnly) 的正文 → OperatorRegistry 的
 * StepResult.value → DAG runner 连线）。散文配方仍只看 observation，零回归。
 */
function toPrimitiveResult(r: {
  observation: string; ok: boolean; detail: string;
  actionLink?: { url: string; label: string };
  displayMarkdown?: string;
  preparatory?: boolean;
  value?: unknown;
}): PrimitiveResult {
  const out: PrimitiveResult = { observation: r.observation, ok: r.ok, detail: r.detail };
  if (r.actionLink) out.actionLink = r.actionLink;
  if (r.displayMarkdown) out.displayMarkdown = r.displayMarkdown;
  if (r.preparatory) out.preparatory = true;
  if ('value' in r) out.value = r.value;
  return out;
}

/**
 * 构造通用宿主原语：web_fetch + web_cache_read + navigate_to + display。
 * webDeps 由上层（接线方）注入，与 createWebToolKit 用的是同一份依赖。
 * JSON / regex 算子由 OperatorRegistry 的 hostOperators 注册。
 */
export function createBasicPrimitives(webDeps: WebFetchToolDeps): SkillPrimitive[] {
  return [
    {
      name: WEB_FETCH_TOOL_NAME,
      definition: WEB_FETCH_WORKFLOW_TOOL,
      idempotent: true,
      outputSchema: {},
      kind: 'io',
      execute: async (args) => toPrimitiveResult(await executeWebFetch(args, webDeps)),
    },
    {
      name: WEB_CACHE_READ_TOOL_NAME,
      definition: WEB_CACHE_READ_WORKFLOW_TOOL,
      idempotent: true,
      outputSchema: {},
      kind: 'io',
      execute: async (args) => toPrimitiveResult(
        executeWebCacheRead(args, webDeps.cache),
      ),
    },
    {
      name: NAVIGATE_TO_TOOL_NAME,
      definition: NAVIGATE_TO_TOOL,
      idempotent: true,
      outputSchema: { type: 'null' },
      kind: 'effect',
      execute: async (input): Promise<PrimitiveResult> => {
        let path = '';
        let label = '';
        let query: Record<string, string> = {};
        try {
          const args = input as {
            path?: unknown; label?: unknown; query?: unknown;
          };
          if (typeof args.path === 'string') path = args.path.trim();
          if (typeof args.label === 'string') label = args.label.trim();
          query = sanitizeNavigateToQuery(args.query);
        } catch {
          // 交给下面的合法性判定统一报「路径不合法」
        }
        if (!isValidNavigateToPath(path)) {
          const observation = 'navigate_to：路径不合法，请给出以 / 开头的站内绝对路径（不含 :// 或 ..）。';
          return { observation, ok: false, detail: '路径不合法' };
        }
        // 真实带参路径由宿主直接渲染成 <a> 并随消息落历史（actionLink）。
        // 模型既看不到 URL，也不该在回复里写链接 —— 规避多轮会话里照抄历史旧链接。
        const finalPath = buildNavigateToPath(path, query);
        const safeLabel = label || path;
        return {
          observation: navigateToObservation(safeLabel, finalPath),
          ok: true,
          detail: `指路 ${finalPath}`,
          actionLink: { url: finalPath, label: safeLabel },
        };
      },
    },
    // 通用 display：纯渲染任意 JSON 或 Markdown → displayMarkdown；正文全程不进模型上下文。
    createDisplayPrimitive(),
  ];
}
