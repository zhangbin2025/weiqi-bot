import type { ModelToolDefinition } from '../model/IModelGateway';
import type { ToolKit, ToolOutcome } from '../chat/ToolLoop';
import type { MemoryPlugin } from './MemoryPlugin';

const MEMORY_READ_TOOL: ModelToolDefinition = {
  name: 'memory_read',
  description: '读取用户明确指定的记忆片段。query 必填；只有用户明确要求展示/加载全部记忆时才传 "*"。用户只说「加载记忆」但没有指定主题时，先询问要加载哪部分，不得默认读取全部。不得自行调用，也不得为了判断是否存在记忆而读取。',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      query: { type: 'string', description: '必填。用户指定的项目、主题或研究关键词；只有用户明确要求全部记忆时传 *。' },
    },
    required: ['query'],
  },
};

const MEMORY_WRITE_TOOL: ModelToolDefinition = {
  name: 'memory_write',
  description: '仅在用户明确要求保存，或用户同意你提出的保存建议后调用。保存内容可以是完整研究报告、项目知识、长期约定或关键决策；不要擅自摘要、截断用户要求完整保存的研究。默认 append 追加；replace 会替换整份记忆文档，只能在用户明确要求整体替换时使用。当前不提供单条删除/局部编辑接口；如果用户要求局部修改或删除，先说明需要读取并重写整份记忆，征得用户同意后再操作，必须保留其它内容。',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      content: { type: 'string', description: '要保存的完整 Markdown 内容。每份独立记忆以一级标题开头，内部用二级/三级标题组织；可包含完整研究过程、架构说明、结论、决策与约定。不要截断完整研究。' },
      mode: { type: 'string', enum: ['append', 'replace'], description: 'append 追加（默认）；replace 替换整份记忆。' },
    },
    required: ['content'],
  },
};

const MEMORY_CLEAR_TOOL: ModelToolDefinition = {
  name: 'memory_clear',
  description: '清空全部记忆。只有用户明确要求清空全部记忆时才调用。',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {},
  },
};

function parseArgs(argsJson: string): Record<string, unknown> {
  const value: unknown = JSON.parse(argsJson);
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('记忆工具参数必须是 JSON 对象');
  }
  return value as Record<string, unknown>;
}

function success(observation: string, detail: string): ToolOutcome {
  return { observation, detail, ok: true };
}

/** 只在当前用户明确提到记忆操作时挂载工具，避免普通对话承担工具定义的 token 成本。 */
export function shouldMountMemoryTools(messages: readonly { role: string; content: unknown }[]): boolean {
  const userMessages = messages.filter((message) => message.role === 'user');
  const latestUser = userMessages[userMessages.length - 1];
  const currentText = textOf(latestUser?.content);
  if (/(记忆|记住|memory|记下来|记一下|存一下|保存吧|存到记忆|加载.{0,12}(之前|历史|研究|项目|保存)|读取.{0,12}(之前|历史|研究|项目|保存)|保存.{0,12}(研究|项目|决策|约定|契约|知识)|(研究|项目|决策|约定|契约|知识).{0,12}保存)/i.test(currentText)) return true;

  // 用户刚刚同意 LLM 提出的「保存到记忆」建议：只认可紧邻的上一条 assistant 消息。
  const latestAssistant = [...messages].reverse().find((message) => message.role === 'assistant');
  const askedToSave = /(保存|存入|记下).{0,20}记忆|记忆.{0,20}(保存|存入)/i.test(textOf(latestAssistant?.content));
  return askedToSave && /^(好|好的|可以|确认|同意|保存吧|是的|要|嗯)(?:[，, ]*(?:请)?(?:保存|存下|记一下|记下来|好))?[。！!，, ]*$/i.test(currentText.trim());
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (part && typeof part === 'object' && 'text' in part) return String((part as { text: unknown }).text);
      return '';
    }).join('\n');
  }
  return '';
}

export function createMemoryToolKit(
  memory: MemoryPlugin,
  onExplicitRead?: (query: string) => Promise<void>,
): ToolKit {
  return {
    tools: [MEMORY_READ_TOOL, MEMORY_WRITE_TOOL, MEMORY_CLEAR_TOOL],
    executors: {
      memory_read: async (argsJson): Promise<ToolOutcome> => {
        const args = parseArgs(argsJson);
        if (typeof args['query'] !== 'string' || !args['query'].trim()) {
          throw new Error('query 必须是非空字符串；读取全部记忆时传 *');
        }
        const content = await memory.read(args['query']);
        if (content && onExplicitRead) await onExplicitRead(args['query']);
        return success(
          content ? `已读取记忆内容（${content.length.toLocaleString('zh-CN')} 字符）：\n\n${content}` : '没有找到匹配的记忆内容。',
          '读取用户指定的记忆',
        );
      },
      memory_write: async (argsJson): Promise<ToolOutcome> => {
        const args = parseArgs(argsJson);
        if (typeof args['content'] !== 'string' || !args['content'].trim()) {
          throw new Error('content 必须是非空字符串');
        }
        const mode = args['mode'] === undefined ? 'append' : args['mode'];
        if (mode !== 'append' && mode !== 'replace') throw new Error('mode 只能是 append 或 replace');
        await memory.write(args['content'], mode);
        return success(
          mode === 'append' ? '已将内容追加到记忆。' : '已用指定内容替换整份记忆。',
          mode === 'append' ? '追加记忆内容' : '替换整份记忆',
        );
      },
      memory_clear: async (argsJson): Promise<ToolOutcome> => {
        parseArgs(argsJson);
        await memory.clear();
        return success('全部记忆已清空。', '清空全部记忆');
      },
    },
  };
}
