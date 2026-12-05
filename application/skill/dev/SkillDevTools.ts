import { getActivePromptManager } from '@application/prompt/PromptManager';
import { getToolPromptSurface } from '@application/prompt/ToolPromptBundles';
/**
 * 「开发」角色的技能开发增量工具集
 * @module application/skill/dev/SkillDevTools
 *
 * 技能开发 = 闲聊的超集：基础 web 工具 + 本轮命中技能的原语（沿用）
 * 之外，再挂两个开发工具：
 * - skill_list：查看本地技能（自建 + 在线安装，含 id / 版本 / 来源 / 完整配方）
 * - skill_write：模型只提交纯声明字段，宿主补 id/version/schemaVersion、
 *   过 parseSkillRecipe 结构校验 + 原语注册表存在性校验，然后落本地库。
 *
 * 边界：
 * - 模型只写声明，绝不生成可执行代码；
 * - primitives 只能引用宿主注册表里已有的原语名，未知原语直接拒绝并回执可选清单；
 * - workflow 配方是纯声明 DAG（steps[].call 引用算子名），同样零代码；
 *   call 可引用当前已启用算子表里的名字（含自建插件算子 <slug>.<method>），
 *   由宿主 WorkflowRunner 按名精确查表，未注册时结构化报「未注册算子」；
 * - 只能创建 / 修订 `user.` 前缀的自建技能；在线安装的配方只读，
 *   更新 / 删除由用户在「🧠 技能」面板操作，模型不得改写；
 * - 修订 = 对同一 id 再 write 一次（整份配方，不是 diff）；
 * - 散文技能保存即时生效（纯声明零代码，不需要人工启用闸门）；
 * - 带 workflow 的配方保存后**未启用**，必须 dev 角色 run_workflow(debug:true)
 *   整条 DAG 跑通才由宿主翻转启用（「调试通过才启用」）；修订会重置闸门。
 *
 * id 生成：新建时可由模型给一个合法的资源库兼容 id（如 `skill.example`）；不给时
 * 由宿主按 name 确定性地生成 `user.` 前缀 id。FNV-1a 32bit（标准具名算法：
 * offset basis 2166136261 / prime 16777619，转 base36）+ 一段可读 ASCII slug；
 * 它只是稳定标识符，不是阈值 / 打分 / tunable 数值。
 * 已存自建技能可用 `newId` 改名（在线安装条目只读，不许改）。
 */

import type { ModelToolDefinition } from '@application/model/IModelGateway';
import type { ToolExecutor, ToolOutcome } from '@application/chat/ToolLoop';
import type { SkillPrimitive } from '@application/skill/SkillTypes';
import { parseSkillRecipe } from '@application/skill/SkillRecipe';
import { isValidResourceId, RESOURCE_ID_HINT } from '@application/skill/ResourceId';
import { NAVIGATE_TO_TOOL_NAME, NAVIGATE_TO_TOOL } from '@application/skill/primitives/BasicPrimitives';
import { nextNumberedName } from '@application/plugin/PluginNaming';
import type { UserSkillStore } from './UserSkillStore';
import type { WorkflowDevHooks } from '../WorkflowTool';

export interface SkillDevDeps {
  /** 用户自建技能库（与面板 / SkillCatalogService 共用同一实例） */
  users: UserSkillStore;
  /** 宿主原语注册表（与 selectSkills / buildSkillToolParts 同一份） */
  primitives: ReadonlyMap<string, SkillPrimitive>;
  /**
   * 可选：当前已启用算子表的名字清单（惰性 getter）。装配根在算子表建好之前
   * 就会构造 devKit，故传函数、每轮写 system 时再求值；插件启停刷新后自动跟上。
   * 不传则 system 不列算子清单（测试 / 精简装配保持旧行为）。
   */
  operatorNames?: () => readonly string[];
}

/** 挂进闲聊工具集的增量片段 */
export interface SkillDevKit {
  tools: ModelToolDefinition[];
  executors: Record<string, ToolExecutor>;
  /** 开发说明 system 片段，追加到本轮 system 尾部 */
  systemSuffix: string;
  /** 每轮动态追加：内置 JSON/regex 算子参数说明，以及可用算子清单。 */
  operatorSuffix?: () => string;
  /**
   * 宿主内部接线（**不是模型工具**）：run_workflow 每次调用动态读候选配方 +
   * debug 跑通后翻转启用。模型无法直接调用，也就绕不过「调试通过才启用」闸门。
   */
  workflowHooks?: WorkflowDevHooks;
}

const SKILL_LIST_TOOL: ModelToolDefinition = {
  name: 'skill_list',
  get description() { return getToolPromptSurface('tool.skill_list', 'model').description; },
  parameters: { type: 'object', properties: {}, additionalProperties: false },
};

const SKILL_RENAME_TOOL: ModelToolDefinition = {
  name: 'skill_rename',
  get description() { return getToolPromptSurface('tool.skill_rename', 'model', { resourceIdHint: RESOURCE_ID_HINT }).description; },
  parameters: {
    type: 'object',
    properties: {
      fromId: { type: 'string', get description() { return getToolPromptSurface('tool.skill_rename', 'model').parameters['fromId']; } },
      newId: { type: 'string', get description() { return getToolPromptSurface('tool.skill_rename', 'model', { resourceIdHint: RESOURCE_ID_HINT }).parameters['newId']; } },
    },
    required: ['fromId', 'newId'], additionalProperties: false,
  },
};

const SKILL_WRITE_TOOL: ModelToolDefinition = {
  name: 'skill_write',
  get description() { return getToolPromptSurface('tool.skill_write', 'model').description; },
  parameters: {
    type: 'object',
    properties: {
      id: {
        type: 'string',
        get description() { return getToolPromptSurface('tool.skill_write', 'model', { resourceIdHint: RESOURCE_ID_HINT }).parameters['id']; },
      },
      name: { type: 'string', get description() { return getToolPromptSurface('tool.skill_write', 'model').parameters['name']; } },
      summary: { type: 'string', get description() { return getToolPromptSurface('tool.skill_write', 'model').parameters['summary']; } },
      routeHint: {
        type: 'array',
        items: { type: 'string' },
        get description() { return getToolPromptSurface('tool.skill_write', 'model').parameters['routeHint']; },
      },
      primitives: {
        type: 'array', items: { type: 'string' },
        get description() { return getToolPromptSurface('tool.skill_write', 'model').parameters['primitives']; },
      },
      secrets: {
        type: 'array',
        items: { type: 'object' },
        get description() { return getToolPromptSurface('tool.skill_write', 'model').parameters['secrets']; },
      },
      category: {
        type: 'string',
        get description() { return getToolPromptSurface('tool.skill_write', 'model').parameters['category']; },
      },
      prompt: {
        type: 'string',
        get description() { return getToolPromptSurface('tool.skill_write', 'model').parameters['prompt']; },
      },
      workflow: {
        type: 'object',
        properties: {
          steps: { type: 'array', items: { type: 'object' } },
        },
        required: ['steps'],
        get description() { return getToolPromptSurface('tool.skill_write', 'model').parameters['workflow']; },
      },
      inputs: {
        type: 'array',
        items: { type: 'object' },
        get description() { return getToolPromptSurface('tool.skill_write', 'model').parameters['inputs']; },
      },
      returnToLLM: {
        type: 'boolean',
        get description() { return getToolPromptSurface('tool.skill_write', 'model').parameters['returnToLLM']; },
      },
      llmProjection: {
        type: 'object',
        properties: {
          keep: {
            type: 'array', items: { type: 'string' },
            get description() { return getToolPromptSurface('tool.skill_write', 'model').parameters['llmProjection.keep']; },
          },
        },
        required: ['keep'],
        additionalProperties: false,
        get description() { return getToolPromptSurface('tool.skill_write', 'model').parameters['llmProjection']; },
      },
    },
    required: ['summary', 'primitives', 'prompt'],
    additionalProperties: false,
  },
};

/** FNV-1a 32bit：标准具名哈希，仅用于把 name 稳定地映射成短 id */
function fnv1a(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 由 name 生成 `user.` 前缀、确定性、可读的稳定 id */
export function makeUserSkillId(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const hash = fnv1a(name).toString(36);
  return `user.${slug ? `${slug}-` : ''}${hash}`;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 把可用原语清单拼成 system 里的说明文字（name + 我们写的工具描述） */
function renderPrimitives(primitives: ReadonlyMap<string, SkillPrimitive>): string {
  const lines: string[] = [];
  for (const [name, prim] of primitives) {
    lines.push(`- ${name}：${prim.definition.description}`);
  }
  return lines.join('\n');
}

/**
 * 引用了 navigate_to 时，写配方的人（模型）必须知道「宿主注入链接」契约。
 * 文案直接派生自工具定义本身（单一出处），不在这里抄第二份、也不会漂移。
 */
function navigateAuthoringHint(primitives: ReadonlyMap<string, SkillPrimitive>): string[] {
  if (!primitives.has(NAVIGATE_TO_TOOL_NAME)) return [];
  return [
    `- 配方引用 ${NAVIGATE_TO_TOOL_NAME} 时，prompt 里也要写清这条契约（照工具定义原话）：`,
    `  ${NAVIGATE_TO_TOOL.description}`,
    '  别在 prompt 里让模型「把链接贴给用户」或给出任何网址模板；链接一律由宿主按钮呈现。',
  ];
}

/** 开发角色追加到 system 的说明片段 */
function buildSystemSuffix(primitives: ReadonlyMap<string, SkillPrimitive>): string {
  return getActivePromptManager().render('skill.dev.system', {
    primitives: renderPrimitives(primitives),
    resourceIdHint: RESOURCE_ID_HINT,
    navigateHint: navigateAuthoringHint(primitives).join('\n'),
  });
}

/** 构造挂到闲聊工具集上的增量片段（工具声明 + 执行器 + system 说明） */
export function createSkillDevKit(deps: SkillDevDeps): SkillDevKit {
  const { users, primitives, operatorNames } = deps;
  const validPrimitiveNames = [...primitives.keys()];

  const listExecutor: ToolExecutor = async (): Promise<ToolOutcome> => {
    try {
      const entries = await users.list();
      if (entries.length === 0) {
        return {
          observation: '当前本地没有任何技能。可以用 skill_write 自建，或在「🧠 技能」→「在线技能」安装官方配方。',
          ok: true, detail: '列出本地技能（空）',
        };
      }
      const lines = entries.map((e) => JSON.stringify({
        id: e.recipe.id, name: e.recipe.name, version: e.recipe.version,
        source: e.source, enabled: e.enabled,
        primitives: e.recipe.primitives,
        ...(e.recipe.routeHint !== undefined ? { routeHint: e.recipe.routeHint } : {}),
        ...(e.recipe.secrets !== undefined ? { secrets: e.recipe.secrets } : {}),
        ...(e.recipe.category !== undefined ? { category: e.recipe.category } : {}),
        ...(e.recipe.workflow !== undefined ? { workflow: e.recipe.workflow } : {}),
        ...(e.recipe.inputs !== undefined ? { inputs: e.recipe.inputs } : {}),
        ...(e.recipe.returnToLLM !== undefined ? { returnToLLM: e.recipe.returnToLLM } : {}),
        ...(e.recipe.llmProjection !== undefined ? { llmProjection: e.recipe.llmProjection } : {}),
        summary: e.recipe.summary,
        prompt: e.recipe.prompt,
      }));
      const observation = [
        `当前有 ${entries.length} 条本地技能（source=custom 为可修订的自建，source=online 为在线安装只读）：`,
        ...lines,
        '修订某条自建技能时把它的 id 原样填进 skill_write，并给出完整配方；在线安装的条目不要改写。',
      ].join('\n');
      return { observation, ok: true, detail: `列出 ${entries.length} 条本地技能` };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { observation: `读取自建技能失败：${reason}`, ok: false, detail: '读取自建技能失败' };
    }
  };

  const renameExecutor: ToolExecutor = async (argsJson: string): Promise<ToolOutcome> => {
    let args: unknown;
    try { args = JSON.parse(argsJson) as unknown; } catch {
      return { observation: '入参不是合法 JSON，未能改名', ok: false, detail: '技能改名失败' };
    }
    if (!isRecord(args)) {
      return { observation: '入参必须是一个对象，未能改名', ok: false, detail: '技能改名失败' };
    }
    const oldId = typeof args['fromId'] === 'string' ? args['fromId'].trim() : '';
    const rawNewId = args['newId'];
    if (oldId === '' || typeof rawNewId !== 'string') {
      return { observation: 'skill_rename 需要 fromId（当前 id）和 newId（新 id）',
        ok: false, detail: '技能改名失败' };
    }
    if (!isValidResourceId(rawNewId)) {
      return { observation: `新 id「${rawNewId}」不合法：${RESOURCE_ID_HINT}。`
        + '这条规则与 weiqi-assets 资源仓一致，发布时不会被校验拒收。',
        ok: false, detail: '技能 id 不合法' };
    }
    const newId = rawNewId.trim();
    if (oldId === newId) {
      return { observation: `技能 ${oldId} 的 id 没变（新旧相同），无需操作。`,
        ok: true, detail: 'id 未变化' };
    }
    try {
      // 与面板「改 ID」按钮共用同一处原子操作：只换 id，配方 / 版本 / 启停全不变。
      const renamed = await users.renameId(oldId, newId);
      return {
        observation:
          `已把自建技能 id 从 ${oldId} 改为 ${newId}：${renamed.recipe.name}，`
          + `v${renamed.recipe.version}，${renamed.enabled ? '已启用' : '停用'}。\n`
          + '配方内容、版本号与启用状态都没变；只换了资源库兼容 id。'
          + (renamed.recipe.workflow !== undefined
            ? '已验收的 workflow 配方仍保持原状态，不需要重跑 debug:true。' : ''),
        ok: true, detail: `技能改名 ${oldId} → ${newId}`,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { observation: `技能改名失败：${reason}`, ok: false, detail: '技能改名失败' };
    }
  };

  const writeExecutor: ToolExecutor = async (argsJson: string): Promise<ToolOutcome> => {
    let args: unknown;
    try {
      args = JSON.parse(argsJson) as unknown;
    } catch {
      return { observation: '入参不是合法 JSON，未能保存技能', ok: false, detail: '技能保存失败' };
    }
    if (!isRecord(args)) {
      return { observation: '入参必须是一个对象，未能保存技能', ok: false, detail: '技能保存失败' };
    }

    // 名称：用户/LLM 不给时，新建自动排号「技能N」（按现有技能名、不撞车）；
    // 修订（显式 id）沿用该技能已有的名字，不因缺字段而把名字改掉。
    // id 生成与配方校验都依赖 name，所以在这两步之前先定下来。
    const entries = await users.list();
    const rawId = args['id'];
    const explicitId = typeof rawId === 'string' && rawId.trim() !== '' ? rawId : undefined;
    const rawName = args['name'];
    // 显式给了名字就原样用（沿用旧行为，宿主不擅自 trim / 截断）；
    // 修订（显式 id）且没给名字时沿用该技能已有名字，不因缺字段把名字改掉；
    // 新建且没给名字时按现有技能名自动排号「技能N」。
    const prior = explicitId !== undefined
      ? entries.find((e) => e.recipe.id === explicitId.trim())
      : undefined;
    let name: string;
    if (typeof rawName === 'string' && rawName.trim() !== '') {
      name = rawName;
    } else {
      name = prior?.recipe.name ?? nextNumberedName('技能', entries.map((e) => e.recipe.name));
    }

    // id：显式给资源库兼容 id 优先；不给则按 name 生成 user. 前缀稳定 id。
    let id: string;
    if (explicitId !== undefined) {
      if (!isValidResourceId(explicitId)) {
        return {
          observation: `技能 id「${explicitId}」不合法：${RESOURCE_ID_HINT}。`
            + '这条规则与 weiqi-assets 资源仓一致，发布时不会被校验拒收。',
          ok: false, detail: '技能 id 不合法',
        };
      }
      id = explicitId.trim();
    } else {
      id = makeUserSkillId(name);
    }

    // 原语存在性校验：与 selectSkills 用的是同一份注册表，保证「造时能引用」=「用时能挂上」
    const primNames = args['primitives'];
    if (Array.isArray(primNames)) {
      const unknown = (primNames as unknown[]).filter(
        (n) => typeof n !== 'string' || !primitives.has(n),
      );
      if (unknown.length > 0) {
        return {
          observation: [
            `primitives 含有宿主不认识的原语：${unknown.map(String).join('、')}。`,
            `可用原语只有：${validPrimitiveNames.join('、')}。请改用其中的名字后重新调用。`,
          ].join('\n'),
          ok: false, detail: '技能引用了未知原语',
        };
      }
    }

    // 部分模型/兼容层会把嵌套 JSON 对象误编码成字符串；workflow 是声明对象，
    // 在入口处做一次宽容解码，仍由唯一解析器执行完整结构校验，不放宽 DSL 本身。
    let workflow = args['workflow'];
    if (typeof workflow === 'string') {
      try {
        workflow = JSON.parse(workflow) as unknown;
      } catch {
        // 保留原值，让 parseSkillRecipe 给出统一、明确的字段类型错误。
      }
    }

    // 结构校验复用唯一解析器：宿主补齐结构字段，模型不写 version / schemaVersion
    const parsed = parseSkillRecipe({
      schemaVersion: 1,
      id,
      version: 1, // 占位；UserSkillStore.save 会按同 id 现有版本 +1 覆盖，模型永远不写版本号
      name,
      summary: args['summary'],
      ...(args['routeHint'] !== undefined ? { routeHint: args['routeHint'] } : {}),
      primitives: args['primitives'],
      ...(args['secrets'] !== undefined ? { secrets: args['secrets'] } : {}),
      ...(args['category'] !== undefined ? { category: args['category'] } : {}),
      ...(workflow !== undefined ? { workflow } : {}),
      ...(args['inputs'] !== undefined ? { inputs: args['inputs'] } : {}),
      ...(args['returnToLLM'] !== undefined ? { returnToLLM: args['returnToLLM'] } : {}),
      ...(args['llmProjection'] !== undefined ? { llmProjection: args['llmProjection'] } : {}),
      prompt: args['prompt'],
    });
    if (!parsed.ok) {
      return {
        observation: `技能配方不合法：${parsed.reason}。请修正字段后重新调用。`,
        ok: false, detail: '技能配方校验失败',
      };
    }

    try {
      const entry = await users.save(parsed.skill);
      const observation = [
        `已保存技能「${entry.recipe.name}」（id=${entry.recipe.id}，v${entry.recipe.version}）。`,
        `描述：${entry.recipe.summary}；引用原语：${entry.recipe.primitives.join('、')}。`,
        ...(entry.recipe.secrets !== undefined
          ? [`声明凭据：${entry.recipe.secrets.map((s) => s.key).join('、')}`
            + `（仅允许发往 ${entry.recipe.secrets.map((s) => s.allowedHosts.join('/')).join('、')}）。`]
          : []),
        ...(entry.recipe.workflow !== undefined
          ? ['带 workflow 的技能：当前状态「未启用（待验收）」。直接调用 run_workflow，'
            + `skillId 填「${entry.recipe.id}」、按 inputs 契约给 inputs，并传 debug:true；`
            + '只有整条 DAG 跑通，宿主才会自动启用（调试通过才启用）；'
            + '此次修订已重置闸门，之前验收通过不代表这一版生效。'
            + '宿主会回灌每步入参/输出与最终交付结果，方便定位是哪一步不对。'
            + '「开发」角色下该工具恒定挂在本轮工具清单里，即使本轮没有用户触发词也能跑；']
          : ['散文技能已即时生效，你可以自己验收，不必等用户再说一句触发词；'
            + '让用户说一句触发词，或按 routeHint 触发即可验收；'
            + '注意：只在 summary / prompt 里描述「抓取 → 提取 → 展示」这类多步流程不会生成可执行 DAG，'
            + '也不会被 run_workflow 验收；若要做成固定工作流，请按同一 id 补 skill_write 的 workflow.steps'
            + '（primitives 填 []），再用 run_workflow + debug:true 逐步核对。']),
        '若不满意，按同一 id 再次 skill_write 给出完整配方即可修订'
          + '（workflow 配方的修订会重新变成「待验收」，需再跑一次 debug:true）。',
      ].join('\n');
      return { observation, ok: true, detail: `已保存技能「${entry.recipe.name}」` };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { observation: `保存技能失败：${reason}`, ok: false, detail: '技能保存失败' };
    }
  };

  // 每轮 system 拼装时再求值：算子表会随插件启停刷新，闭包不捕获旧快照。
  // 未注入 getter 时不产生该片段（测试 / 精简装配零回归）。
  const operatorSuffix = (): string => {
    const jsonMethods = ['parse', 'stringify', 'get', 'set', 'select', 'pluck', 'concat', 'unique', 'append', 'groupCount', 'sortBy', 'take', 'isEmpty', 'assert', 'flatten', 'toString'];
    const regexMethods = ['match', 'extract', 'replace'];
    const methodHelp = [
      '【内置 JSON 算子参数】',
      ...jsonMethods.map((method) => '- ' + getToolPromptSurface('tool.workflow_json', 'workflow', { method }).description),
      '【内置正则算子参数】',
      ...regexMethods.map((method) => '- ' + getToolPromptSurface('tool.workflow_regex', 'workflow', { method }).description),
    ];
    if (operatorNames === undefined) return methodHelp.join('\n');
    const names = [...operatorNames()].sort();
    const list = names.length > 0
      ? names.map((n) => `- ${n}`).join('\n')
      : '- （当前无已启用插件算子；内置原语与上方 JSON/正则算子仍可作为 call 使用）';
    return [
      ...methodHelp,
      '【当前已启用算子（workflow.steps[].call 可引用内置原语或这里列出的名字）】',
      list,
      '插件算子形如 <slug>.<method>；未注册的名字运行时会结构化报「未注册算子」。',
    ].join('\n');
  };

  return {
    tools: [SKILL_LIST_TOOL, SKILL_WRITE_TOOL, SKILL_RENAME_TOOL],
    executors: {
      [SKILL_LIST_TOOL.name]: listExecutor,
      [SKILL_WRITE_TOOL.name]: writeExecutor,
      [SKILL_RENAME_TOOL.name]: renameExecutor,
    },
    get systemSuffix() { return buildSystemSuffix(primitives); },
    ...(operatorSuffix !== undefined ? { operatorSuffix } : {}),
    workflowHooks: {
      // 含未启用条目：刚 skill_write 出来的 workflow 配方才能被同轮 debug 跑到。
      // chat/路由仍只吃 enabled 配方（SkillCatalogService.loadSkills 口径不变）。
      listCandidates: async () => (await users.list()).map((e) => ({
        recipe: e.recipe, enabled: e.enabled,
      })),
      accept: (skillId: string) => users.setEnabled(skillId, true),
    },
  };
}
