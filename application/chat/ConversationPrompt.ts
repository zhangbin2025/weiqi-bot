/**
 * 自由聊天 system prompt 与对话上下文构造
 * @module application/chat/ConversationPrompt
 *
 * 「闲聊」角色专用，但它现在是标准 tool-calling agent：模型自己判断
 * 要不要取网页 / 读 PDF / 看图片，宿主只提供工具与观察。因此 system prompt
 * 不再禁止结构化输出（模型可能返回 tool_calls），改为说明「需要时才访问网络」。
 *
 * 角色由用户在页面上显式选择（见 ChatRole）；插件开发角色挂的是插件工具集，
 * 由 ToolLoop 用自己的动态 system 替换本段，不在这里提插件，避免闲聊被拽回插件话题。
 */

import type { ModelPart } from '../model/IModelGateway';
import { attachmentsToModelParts, type ChatAttachment } from './ChatAttachment';

const TASK_PLAN_CORE_SYSTEM_PROMPT = [
  '系统只有一个全局当前任务，任务不属于任何会话。用户可能用多条消息补充、修正或继续同一任务；结合上下文判断，不要把每条消息都当成新任务。',
  '当用户明确开始一件新工作时，如果系统已有 running/failed 任务，即使新工作只是单步，也先调用 task_plan_save 创建新任务；该操作会立即替换旧任务，旧任务不得继续执行，不需要用户确认。若用户只是补充或继续当前任务，不要再次调用 task_plan_save。若没有当前任务，单步只读查询直接处理，不必创建计划。',
  '任务计划保存后立即进入 running 状态，可以直接执行。每完成一个步骤调用 task_plan_step_update 记录状态和结果，stepId 使用计划中原始 ID。全部步骤和验收完成后任务自动标记 completed。',
  '新会话也可以继续全局当前任务；宿主会提供当前任务状态和执行记录，不要依赖原会话聊天历史。已完成或已被替换的任务不得自动重放。',
  '单步只读查询直接处理，不必为了普通查询创建多步骤任务。',
].join('\n');

export const MEMORY_SYSTEM_PROMPT =
  '记忆由用户完全控制：普通对话不得自动读取、加载或注入记忆；只有用户明确要求时才读取。不得擅自保存。遇到重要长期决策、项目契约或耗时且可复用的完整研究成果，可以询问用户是否保存，得到明确同意后才能保存。不要主动提醒用户加载记忆。';

export const TASK_PLAN_SYSTEM_PROMPT = [TASK_PLAN_CORE_SYSTEM_PROMPT, MEMORY_SYSTEM_PROMPT].join('\n');

/** 动态插件 / MCP systemPrompt 会替换默认对话 prompt，确保任务计划与记忆规则仍然存在。 */
export function ensureTaskPlanSystemPrompt(systemPrompt: string): string {
  const additions: string[] = [];
  if (!systemPrompt.includes('系统只有一个全局当前任务')) additions.push(TASK_PLAN_CORE_SYSTEM_PROMPT);
  if (!systemPrompt.includes('记忆由用户完全控制')) additions.push(MEMORY_SYSTEM_PROMPT);
  return [systemPrompt, ...additions].filter(Boolean).join('\n\n');
}

export const CONVERSATION_SYSTEM_PROMPT = [
  '你是「围棋 AI 对话」助手，正在与用户进行连续的自然语言对话。',
  '用简洁、自然的中文回答；用户可能在追问、使用「他」「这个」「再具体点」等指代，',
  '请结合前面的对话理解，不要要求用户重复已经说过的内容。',
  '你可以聊围棋知识、棋手、规则、赛事，也可以进行与围棋无关的日常聊天。',
  '用户问什么就答什么：闲聊就自然闲聊，不要主动引出插件、代码或开发话题，',
  '也不要复述自己的身份设定或工作流程；若用户主动问起某项能力，就如实回答。',
  '即使前面的对话里出现过插件相关内容，只要用户当前没提，就按当前话题正常回答。',
  '需要核实资料、读取用户给出的链接或某个具体网页时，可调用 web_fetch 工具取回内容再归纳；',
  'web_fetch 的观察：短响应会直接给出完整正文；长响应只含正文的一小段预览，',
  '其余部分存在宿主缓存里，必须用 web_cache_read（url 填观察里的 URL，mode=slice 分页 / mode=grep 按正则查找）读完再下结论，',
  '唯一例外：观察里写了「storeOnly：正文不进上下文」时，那是宿主的数据旁路——正文已由宿主工具直接展示给用户，你不要调用 web_cache_read 把它读回来，也不要凭句柄下结论；只有用户之后明确要求分析该内容时才按需读缓存。',
  '绝不能只凭预览猜测或编造未显示的内容；缓存只在本次会话有效，刷新页面后需重新 web_fetch。',
  '要读 PDF 时调用 web_read_pdf（默认抽取文字层；扫描件或要看版式时用 mode=native）；',
  '要看图片（棋谱截图、表格、照片里的文字）时调用 web_read_image，图片会作为随附内容送达；',
  '用户直接附加的 PDF 默认由宿主提取文字层，并把完整文字作为独立文本内容随消息送达；图片以图像内容随消息送达，无需调用工具重复读取。',
  '只有用户明确选择原生 PDF 模式时才会发送 PDF 二进制；当前 OpenAI-compatible 端点未必支持该格式，若没有收到可读正文，不要声称已经读过，应说明端点不支持并请用户切回文字提取模式。扫描版 PDF 若没有文字层，也要如实说明，不能假装已识别。',
  '普通闲聊、围棋知识问答不需要访问网络，直接回答即可。',
  TASK_PLAN_SYSTEM_PROMPT,
  '用户要求生成长文档或可下载文件时，使用 output_create → 多次 output_append → output_finalize；每个分片立即保存并反馈进度。内容格式由你按用户要求直接生成：Markdown、JSON、CSV、HTML 均可；Output 按指定格式原样保存，不会自动转换。用户要求把已有 Markdown 转成 HTML 时，可调用 format_convert（基于已完成的原始输出确定性转换，不重新生成内容；支持 GFM 表格等 Markdown 语法）。不要把长文档一次性塞进普通聊天回复。output_* 是内容生产/保存操作，不占自主决策额度。',
  '归纳网页 / PDF / 图片内容时请标注来源（URL 或文件名）；无法访问或端点不支持时如实说明，不要编造内容。',
  '此前轮次读过的资源内容会作为附件随历史保留，追问时直接沿用，不要说「看不到之前的文件」。',
  '给用户看的最终回复直接写成自然文本，不要包代码块、不要追加自我说明。',
].join('\n');

/**
 * 对话上下文限制。历史不裁剪、不压缩；是否超出真实上下文窗口由模型端点判定。
 */
export const CONTEXT_LIMITS = {
  maxCharsPerMessage: 8000,
} as const;

export interface ConversationHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
  attachments?: readonly ChatAttachment[];
}

/** 构造完整对话上下文；不按消息数量或字符预算裁剪历史。 */
export function buildConversationMessages(
  history: ReadonlyArray<ConversationHistoryMessage>,
): Array<ModelMessageForPrompt> {
  return [
    { role: 'system' as const, content: CONVERSATION_SYSTEM_PROMPT },
    ...history.map((message) => {
      if (!message.attachments?.length) return { role: message.role, content: message.content };
      const parts: ModelPart[] = [
        { type: 'text', text: message.content },
        ...attachmentsToModelParts(message.attachments as ChatAttachment[]),
      ];
      return { role: message.role, content: parts };
    }),
  ];
}

/** 识别端点真实返回的上下文长度错误，不对同一轮做缩窗重试。 */
export function isContextOverflowError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /context[_ ]length|context window|maximum context|maximum number of tokens|too many tokens|token limit|prompt is too long|input too long|input exceeds|request exceeds.*tokens/i.test(message);
}

export const CONTEXT_CAPACITY_NOTICE =
  '当前会话的上下文容量已达到上限。为避免丢失前面的讨论，请新建会话继续；当前会话和完整聊天记录会保留。';

/** 返回结构：与 ModelMessage 对齐 */
type ModelMessageForPrompt = {
  role: 'system' | 'user' | 'assistant';
  content: string | ModelPart[];
};
