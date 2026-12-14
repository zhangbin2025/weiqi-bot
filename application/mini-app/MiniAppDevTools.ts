import type { ModelToolDefinition } from '../model/IModelGateway';
import type { ToolKit, ToolOutcome } from '../chat/ToolLoop';
import { MiniAppStore } from './MiniAppStore';
import { getPromptText } from '../prompt/PromptManager';

const tools: ModelToolDefinition[] = [
  {
    name: 'miniapp_save',
    description: '将完整的小程序应用保存到宿主的小程序资源库，供助手的小程序管理入口打开运行；不是生成可下载的 HTML 网页。V1 提交 manifest 和完整单文件 HTML，使用原生 CSS/JavaScript，通过 window.miniapp.llm.chat(messages)、window.miniapp.storage.get(key)、window.miniapp.storage.set(key,value) 调用宿主能力。',
    parameters: {
      type: 'object',
      properties: {
        manifest: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '稳定的小程序 id，例如 go-qa' },
            name: { type: 'string' },
            description: { type: 'string' },
            version: { type: 'string', description: '语义版本，例如 1.0.0' },
            entry: { type: 'string', enum: ['index.html'] },
          },
          required: ['id', 'name', 'description', 'version', 'entry'],
          additionalProperties: false,
        },
        html: { type: 'string', description: '完整、可直接运行的 index.html 源码，保存到宿主小程序资源库；禁止外部 CDN、npm 包或网络请求' },
      },
      required: ['manifest', 'html'],
      additionalProperties: false,
    },
  },
  {
    name: 'miniapp_list',
    description: '列出当前已保存的小程序及其名称、描述和版本。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'miniapp_delete',
    description: '删除指定小程序及其独立运行数据。',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
];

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

/** 只在「开发」角色装配：模型可创建、列举和删除小程序，不触碰宿主其他数据。 */
export function createMiniAppDevToolKit(store: MiniAppStore): ToolKit {
  return {
    tools,
    systemPrompt: async () => getPromptText('miniapp.dev.system'),
    executors: {
      miniapp_save: async (argsJson) => {
        try {
          const args = parseArgs(argsJson);
          const bundle = await store.save(args['manifest'], args['html']);
          return outcome(
            `小程序已保存：${bundle.manifest.name}（${bundle.manifest.id}，v${bundle.manifest.version}）。源码长度 ${bundle.html.length} 字符。请告知用户从助手的「小程序」管理入口打开运行。`,
            true,
            `保存小程序 ${bundle.manifest.id}`,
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
