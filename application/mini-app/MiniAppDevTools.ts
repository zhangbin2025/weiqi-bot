import type { ModelToolDefinition } from '../model/IModelGateway';
import type { ToolKit, ToolOutcome } from '../chat/ToolLoop';
import { MiniAppStore } from './MiniAppStore';
import { getPromptText } from '../prompt/PromptManager';
import { getToolPromptSurface } from '../prompt/ToolPromptBundles';

const tools: ModelToolDefinition[] = [
  {
    name: 'miniapp_save',
    get description() { return getToolPromptSurface('tool.miniapp_save', 'model').description; },
    parameters: {
      type: 'object',
      properties: {
        manifest: {
          type: 'object',
          properties: {
            id: { type: 'string', get description() { return getToolPromptSurface('tool.miniapp_save', 'model').parameters['manifest.id']; } },
            name: { type: 'string' },
            description: { type: 'string' },
            version: { type: 'string', get description() { return getToolPromptSurface('tool.miniapp_save', 'model').parameters['manifest.version']; } },
            category: { type: 'string', get description() { return getToolPromptSurface('tool.miniapp_save', 'model').parameters['manifest.category']; } },
            entry: { type: 'string', enum: ['index.html'] },
          },
          required: ['id', 'name', 'description', 'version', 'entry'],
          additionalProperties: false,
        },
        html: { type: 'string', get description() { return getToolPromptSurface('tool.miniapp_save', 'model').parameters['html']; } },
      },
      required: ['manifest', 'html'],
      additionalProperties: false,
    },
  },
  {
    name: 'miniapp_list',
    get description() { return getToolPromptSurface('tool.miniapp_list', 'model').description; },
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'miniapp_list_files',
    get description() { return getToolPromptSurface('tool.miniapp_list_files', 'model').description; },
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', get description() { return getToolPromptSurface('tool.miniapp_list_files', 'model').parameters['id']; } },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'miniapp_read_file',
    get description() { return getToolPromptSurface('tool.miniapp_read_file', 'model').description; },
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', get description() { return getToolPromptSurface('tool.miniapp_read_file', 'model').parameters['id']; } },
        path: { type: 'string', get description() { return getToolPromptSurface('tool.miniapp_read_file', 'model').parameters['path']; } },
      },
      required: ['id', 'path'],
      additionalProperties: false,
    },
  },
  {
    name: 'miniapp_write_file',
    get description() { return getToolPromptSurface('tool.miniapp_write_file', 'model').description; },
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', get description() { return getToolPromptSurface('tool.miniapp_write_file', 'model').parameters['id']; } },
        path: { type: 'string', get description() { return getToolPromptSurface('tool.miniapp_write_file', 'model').parameters['path']; } },
        content: { type: 'string', get description() { return getToolPromptSurface('tool.miniapp_write_file', 'model').parameters['content']; } },
      },
      required: ['id', 'path', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'miniapp_delete_file',
    get description() { return getToolPromptSurface('tool.miniapp_delete_file', 'model').description; },
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', get description() { return getToolPromptSurface('tool.miniapp_delete_file', 'model').parameters['id']; } },
        path: { type: 'string', get description() { return getToolPromptSurface('tool.miniapp_delete_file', 'model').parameters['path']; } },
      },
      required: ['id', 'path'],
      additionalProperties: false,
    },
  },
  {
    name: 'miniapp_delete',
    get description() { return getToolPromptSurface('tool.miniapp_delete', 'model').description; },
    parameters: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
];

const MINIAPP_HELP_TOPICS = {
  llm: 'miniapp.dev.llm',
  input: 'miniapp.dev.input',
  network: 'miniapp.dev.network',
  storage: 'miniapp.dev.storage',
  navigation: 'miniapp.dev.navigation',
  output: 'miniapp.dev.output',
  ui: 'miniapp.dev.ui',
  existing: 'miniapp.dev.existing',
} as const;

const MINIAPP_HELP_TOOL: ModelToolDefinition = {
  name: 'miniapp_help',
  description: '按需读取小程序开发专题。只有当前需求确实涉及对应能力时才调用；不要为了了解接口而逐项读取。',
  parameters: {
    type: 'object',
    properties: {
      topic: {
        type: 'string',
        enum: Object.keys(MINIAPP_HELP_TOPICS),
        description: 'llm=AI调用；input=宿主附件与文本输入；network=公开网络请求；storage=本地持久化；navigation=宿主站内导航；output=统一输出弹层；ui=沙箱与响应式界面；existing=读取和增量修改已有小程序。',
      },
    },
    required: ['topic'],
    additionalProperties: false,
  },
};

async function readMiniAppHelp(argsJson: string): Promise<ToolOutcome> {
  let args: Record<string, unknown>;
  try {
    args = parseArgs(argsJson);
  } catch (error) {
    return outcome(error instanceof Error ? error.message : String(error), false, '小程序专题帮助参数错误');
  }
  const topic = args['topic'];
  if (typeof topic !== 'string' || !Object.prototype.hasOwnProperty.call(MINIAPP_HELP_TOPICS, topic)) {
    return outcome('专题必须是 llm、input、network、storage、navigation、output、ui 或 existing。', false, '未知小程序专题');
  }
  const promptId = MINIAPP_HELP_TOPICS[topic as keyof typeof MINIAPP_HELP_TOPICS];
  return {
    observation: `【小程序开发专题：${topic}】\n${getPromptText(promptId)}`,
    ok: true,
    detail: `读取小程序开发专题 ${topic}`,
    preparatory: true,
  };
}

function parseArgs(argsJson: string): Record<string, unknown> {
  const value: unknown = JSON.parse(argsJson);
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('小程序工具参数必须是 JSON 对象');
  }
  return value as Record<string, unknown>;
}

function outcome(observation: string, ok: boolean, detail: string): ToolOutcome {
  return { observation, ok, detail, ...(detail.startsWith('列出') ? { preparatory: true } : {}) };
}

/** 只在「开发」角色装配：模型可逐文件维护小程序，不触碰宿主其他数据。 */
export function createMiniAppDevToolKit(store: MiniAppStore): ToolKit {
  return {
    // 入口 kit 本身不向模型暴露任何小程序工具；只有 help(mini-app) 才开放模块工具。
    tools: [],
    helpModules: {
      'mini-app': {
        content: async () => getPromptText('miniapp.dev.system'),
        tools: [...tools, MINIAPP_HELP_TOOL],
      },
    },
    executors: {
      miniapp_help: readMiniAppHelp,
      miniapp_save: async (argsJson) => {
        try {
          const args = parseArgs(argsJson);
          const bundle = await store.save(args['manifest'], args['html']);
          return outcome(
            `小程序入口已保存：${bundle.manifest.name}（${bundle.manifest.id}，v${bundle.manifest.version}）。当前文件数 ${Object.keys(bundle.files).length}。请用 miniapp_write_file 按需增加或修改 CSS/JavaScript 文件。请告知用户从助手的「小程序」管理入口打开运行。`,
            true,
            `保存小程序入口 ${bundle.manifest.id}`,
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return outcome(`小程序保存失败：${message}`, false, '小程序保存失败');
        }
      },
      miniapp_list: async () => {
        try {
          const apps = await store.list();
          return outcome(
            apps.length
              ? `已保存的小程序：\n${apps.map((app) => `- ${app.name}（${app.id}，v${app.version}）：${app.description}`).join('\n')}`
              : '当前没有已保存的小程序。',
            true,
            `列出 ${apps.length} 个小程序`,
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return outcome(`读取小程序列表失败：${message}`, false, '读取小程序列表失败');
        }
      },
      miniapp_list_files: async (argsJson) => {
        try {
          const id = parseArgs(argsJson)['id'];
          if (typeof id !== 'string') throw new Error('缺少小程序 id');
          const files = await store.listFiles(id);
          return outcome(
            files.length ? `小程序 ${id} 的文件：\n${files.map((path) => '- ' + path).join('\n')}` : `小程序 ${id} 没有文件`,
            true,
            `列出小程序文件 ${id}`,
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return outcome(`读取小程序文件清单失败：${message}`, false, '读取小程序文件清单失败');
        }
      },
      miniapp_read_file: async (argsJson) => {
        try {
          const args = parseArgs(argsJson);
          if (typeof args['id'] !== 'string' || typeof args['path'] !== 'string') {
            throw new Error('必须提供小程序 id 和文件 path');
          }
          const content = await store.readFile(args['id'], args['path']);
          return outcome(`文件 ${args['path']} 内容：\n${content}`, true, `读取小程序文件 ${args['path']}`);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return outcome(`读取小程序文件失败：${message}`, false, '读取小程序文件失败');
        }
      },
      miniapp_write_file: async (argsJson) => {
        try {
          const args = parseArgs(argsJson);
          if (typeof args['id'] !== 'string' || typeof args['path'] !== 'string') {
            throw new Error('必须提供小程序 id 和文件 path');
          }
          const bundle = await store.writeFile(args['id'], args['path'], args['content']);
          return outcome(
            `已写入 ${args['id']}/${args['path']}；工程当前共 ${Object.keys(bundle.files).length} 个文件。`,
            true,
            `写入小程序文件 ${args['path']}`,
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return outcome(`写入小程序文件失败：${message}`, false, '写入小程序文件失败');
        }
      },
      miniapp_delete_file: async (argsJson) => {
        try {
          const args = parseArgs(argsJson);
          if (typeof args['id'] !== 'string' || typeof args['path'] !== 'string') {
            throw new Error('必须提供小程序 id 和文件 path');
          }
          await store.deleteFile(args['id'], args['path']);
          return outcome(`已删除文件 ${args['id']}/${args['path']}。`, true, `删除小程序文件 ${args['path']}`);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return outcome(`删除小程序文件失败：${message}`, false, '删除小程序文件失败');
        }
      },
      miniapp_delete: async (argsJson) => {
        try {
          const id = parseArgs(argsJson)['id'];
          if (typeof id !== 'string') throw new Error('缺少小程序 id');
          await store.delete(id);
          return outcome(`小程序 ${id} 及其运行数据已删除。`, true, `删除小程序 ${id}`);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return outcome(`小程序删除失败：${message}`, false, '小程序删除失败');
        }
      },
    },
  };
}
