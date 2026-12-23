import { describe, expect, it } from 'vitest';
import { WEB_FETCH_TOOL } from '../../chat/WebFetchTool';
import { WEB_CACHE_READ_TOOL } from '../../chat/WebFetchCache';
import { createBasicPrimitives } from '../../skill/primitives/BasicPrimitives';
import { getToolPromptBundle, getToolPromptSurface, withToolPromptSurface } from '../ToolPromptBundles';
import { validateToolPromptBundle } from '../ToolPromptContract';
import { getPromptEntries, PromptManager } from '../PromptManager';

describe('稳定工具提示词包', () => {
  it('明确要求交付文件时必须优先使用 output，而不是聊天代码块', () => {
    const system = getPromptEntries().find((entry) => entry.id === 'chat.conversation.system')?.content ?? '';
    expect(system).toContain('必须优先调用 help(module="output")');
    expect(system).toContain('用户上传的附件由宿主自动解析并随消息提供');
    expect(system).toContain('公开网页 PDF、图片和网页正文统一通过 help(module="web") 查阅');
    expect(system).not.toContain('help(module="files")');
    expect(system).toContain('output_create → output_append → output_finalize');
    const output = getPromptEntries().find((entry) => entry.id === 'module.output.help')?.content ?? '';
    expect(output).toContain('不要先尝试把文件内容贴在聊天里');
  });

  it('help 的模块参数说明明确要求按用途选择，而不是只看模块名', () => {
    const help = getToolPromptSurface('tool.help', 'model');
    expect(help.description).toContain('根据用户目标匹配用途');
    expect(help.parameters.module).toContain('逐项列出当前可用模块及其用途');
  });

  it('所有 help 模块能力简介均由统一提示词模块管理', () => {
    const descriptions = getPromptEntries().filter((entry) => entry.id.startsWith('module.help.description.'));
    expect(descriptions.map((entry) => entry.id).sort()).toEqual([
      'module.help.description.browser', 'module.help.description.display',
      'module.help.description.github',
      'module.help.description.kv', 'module.help.description.memory',
      'module.help.description.mini-app', 'module.help.description.output',
      'module.help.description.plugin', 'module.help.description.skill',
      'module.help.description.task', 'module.help.description.web',
    ].sort());
    expect(descriptions.find((entry) => entry.id === 'module.help.description.output')?.content).toContain('作为附件交付');
    expect(descriptions.find((entry) => entry.id === 'module.help.description.web')?.content).toContain('PDF 与图片');
    expect(getPromptEntries().some((entry) => entry.id === 'module.files.help')).toBe(false);
    expect(descriptions.find((entry) => entry.id === 'module.help.description.web')?.content).toContain('PDF 与图片');
    expect(getPromptEntries().some((entry) => entry.id === 'module.files.help')).toBe(false);
  });

  it('help 工具本身也通过集中提示词契约管理', () => {
    const help = getToolPromptSurface('tool.help', 'model');
    expect(help.description).toContain('按需展开');
    expect(help.parameters.module).toContain('模块列表');
    expect(help.templates?.unknownModule).toContain('{{modules}}');
    expect(help.templates?.toolsOpened).toContain('后续模型请求');
  });
  it('本轮迁移的每个工具提示词包都完整符合宿主接口', () => {
    const ids = [
      'tool.web_fetch', 'tool.web_cache_read', 'tool.web_read_pdf', 'tool.web_read_image',
      'tool.browser_capture', 'tool.browser_capture_read', 'tool.browser_capture_list',
      'tool.help', 'tool.memory_read', 'tool.memory_write', 'tool.memory_clear',
      'tool.task_plan_save', 'tool.task_plan_step_update', 'tool.display', 'tool.navigate_to',
      'tool.http_fetch_auth', 'tool.secret_prompt',
      'tool.kv.read', 'tool.kv.write', 'tool.kv.remove', 'tool.kv.list', 'tool.kv.slice', 'tool.kv.query', 'tool.kv.blob',
      'tool.output_create', 'tool.output_append', 'tool.output_finalize', 'tool.format_convert',
      'tool.workflow_result_read', 'tool.run_workflow', 'tool.storage.get', 'tool.storage.set', 'tool.storage.delete',
      'tool.skill_list', 'tool.skill_rename', 'tool.skill_write',
      'tool.plugin_list', 'tool.plugin_show', 'tool.plugin_history', 'tool.plugin_write', 'tool.plugin_debug',
      'tool.plugin_toggle', 'tool.plugin_delete', 'tool.plugin_apply', 'tool.plugin_rollback', 'tool.plugin_rename',
      'tool.workflow_json', 'tool.workflow_regex', 'tool.output_operator_create', 'tool.output_operator_append',
      'tool.output_operator_finalize', 'tool.output_operator_markdown_to_html',
      'tool.miniapp_save', 'tool.miniapp_list', 'tool.miniapp_list_files', 'tool.miniapp_read_file',
      'tool.miniapp_write_file', 'tool.miniapp_delete_file', 'tool.miniapp_delete',
      'tool.miniapp_debug_run', 'tool.miniapp_debug_read',
      'tool.local_plugin_list', 'tool.local_plugin_read', 'tool.local_skill_list', 'tool.local_skill_read',
      'tool.local_miniapp_list', 'tool.local_miniapp_list_files', 'tool.local_miniapp_read_file',
    ];
    for (const id of ids) expect(getToolPromptBundle(id), id).toBeTruthy();
  });


  it('本地自建资源只读工具均已登记模型提示词契约', () => {
    const ids = [
      'tool.local_plugin_list', 'tool.local_plugin_read',
      'tool.local_skill_list', 'tool.local_skill_read',
      'tool.local_miniapp_list', 'tool.local_miniapp_list_files', 'tool.local_miniapp_read_file',
    ];
    for (const id of ids) {
      expect(getToolPromptSurface(id, 'model').description, id).toBeTruthy();
      expect(validateToolPromptBundle(id, getToolPromptBundle(id)), id).toEqual([]);
    }
    expect(validateToolPromptBundle('tool_local_plugin_list', getToolPromptBundle('tool.local_plugin_list'))).toEqual([]);
  });

  it('下划线形式的工具提示词 ID 会规范化到宿主点号 Prompt ID', async () => {
    const manager = new PromptManager();
    await manager.initialize([{
      id: 'tool.local_plugin_list', name: 'local plugin list', content: '{}',
      source: 'test', version: 1, updatedAt: 0, module: 'local-resources', level: 'tool',
    }]);
    const bundle = getToolPromptBundle('tool.local_plugin_list');
    await expect(manager.applyToolPromptOverrides(
      { tool_local_plugin_list: bundle }, 'test',
    )).resolves.toBe(1);
    expect(JSON.parse(manager.get('tool.local_plugin_list'))).toEqual(bundle);
  });

  it('Mini App 工具说明从稳定 Prompt ID 读取', () => {
    const save = getToolPromptSurface('tool.miniapp_save', 'model');
    expect(save.description).toContain('宿主小程序资源库');
    expect(save.parameters['manifest.id']).toContain('稳定');
    expect(save.parameters['manifest.version']).toContain('语义版本');
    expect(save.parameters['manifest.category']).toContain('用户明确指定的类别');
    expect(save.parameters['html']).toContain('完整可运行的 index.html 入口源码');
    expect(save.parameters['html']).toContain('原生 CSS/JavaScript');
    expect(getToolPromptSurface('tool.miniapp_list', 'model').description).toContain('列出');
    expect(getToolPromptSurface('tool.miniapp_list_files', 'model').description).toContain('全部工程文件路径');
    expect(getToolPromptSurface('tool.miniapp_read_file', 'model').parameters['path']).toContain('工程相对路径');
    expect(getToolPromptSurface('tool.miniapp_write_file', 'model').parameters['content']).toContain('当前文件');
    expect(getToolPromptSurface('tool.miniapp_delete_file', 'model').parameters.path).toContain('不能删除 index.html');
    expect(getToolPromptSurface('tool.miniapp_delete', 'model').parameters['id']).toContain('准确 ID');
    expect(getToolPromptSurface('tool.miniapp_delete', 'model').parameters['id']).toContain('无法通过本地列表恢复');
    expect(getToolPromptSurface('tool.miniapp_debug_run', 'model').description).toContain('临时调试副本');
    expect(getToolPromptSurface('tool.miniapp_debug_read', 'model').description).toContain('宿主 API');
  });

  it('第一批修复：图片格式、浏览器采集读取和工作流结果读取与执行能力一致', () => {
    const image = getToolPromptSurface('tool.web_read_image', 'model');
    expect(image.description).toContain('PNG/JPEG/WebP/BMP');
    expect(image.description).not.toContain('GIF');

    const capture = getToolPromptSurface('tool.browser_capture_read', 'model');
    expect(capture.description).toContain('group');
    expect(capture.description).toContain('unique');
    expect(capture.parameters.group).toContain('缺省 0=完整匹配');
    expect(capture.parameters.unique).toContain('去重');

    const workflow = getToolPromptSurface('tool.workflow_result_read', 'model');
    expect(workflow.description).toContain('match');
    expect(workflow.description).not.toContain('grep');
    expect(workflow.parameters.group).toContain('缺省 0=完整匹配');
    expect(workflow.parameters.unique).toContain('去重');
    expect(workflow.parameters).not.toHaveProperty('before');
    expect(workflow.parameters).not.toHaveProperty('after');
  });

  it('第二批修复：JSON / regex 每个宿主算子按方法呈现参数说明', () => {
    const jsonMethods = ['parse', 'stringify', 'get', 'set', 'select', 'pluck', 'concat', 'unique', 'append', 'groupCount', 'sortBy', 'take', 'isEmpty', 'assert', 'flatten', 'toString'];
    for (const method of jsonMethods) {
      const surface = getToolPromptSurface('tool.workflow_json', 'workflow', { method });
      expect(surface.description, method).toContain(`算子：${method}`);
      expect(surface.description, method).toContain('参数');
      expect(surface.description, method).not.toContain('{{methodHelp}}');
    }
    expect(getToolPromptSurface('tool.workflow_json', 'workflow', { method: 'select' }).description).toContain('where');
    expect(getToolPromptSurface('tool.workflow_json', 'workflow', { method: 'set' }).description).toContain('nextValue');

    const regexMethods = ['match', 'extract', 'replace'];
    for (const method of regexMethods) {
      const surface = getToolPromptSurface('tool.workflow_regex', 'workflow', { method });
      expect(surface.description).toContain(method);
      expect(surface.description).toContain('参数');
      expect(surface.description).not.toContain('{{methodHelp}}');
    }
    expect(getToolPromptSurface('tool.workflow_regex', 'workflow', { method: 'extract' }).description).toContain('withIndex');
  });

  it('skill_write 的工作流 DSL 描述覆盖 forEach / repeat / ifElse', () => {
    const workflow = getToolPromptSurface('tool.skill_write', 'model').parameters.workflow;
    for (const keyword of ['forEach', 'repeat', 'ifElse', '{{item}}', '{{index}}', '{{state.path}}', 'maxIterations', 'stateFrom', 'until']) {
      expect(workflow).toContain(keyword);
    }
    expect(workflow).not.toContain('无表达式/条件/循环');
    expect(getToolPromptSurface('tool.skill_write', 'model').parameters.name).toContain('修订已有技能时省略则保留原名称');
  });

  it('第三批修复：网页读取、浏览器采集、任务步骤和认证抓取说明与运行时一致', () => {
    const fetch = getToolPromptSurface('tool.web_fetch', 'model');
    expect(fetch.parameters.headers).toContain('Proxy-*');
    expect(fetch.parameters.headers).toContain('控制字符');

    const cache = getToolPromptSurface('tool.web_cache_read', 'model');
    expect(cache.description).toContain('group 缺省或为 0 时返回完整匹配');
    expect(cache.parameters.group).toContain('正数=对应捕获组索引');

    const capture = getToolPromptSurface('tool.browser_capture', 'model');
    expect(capture.description).toContain('不会自动等待后续帧');
    expect(capture.description).toContain('ws/http 路径还要求 document 快照先到');

    const update = getToolPromptSurface('tool.task_plan_step_update', 'model');
    expect(update.description).toContain('开始执行步骤前先更新为 in_progress');
    expect(update.description).toContain('整个任务计划进入 failed 状态');
    expect(update.parameters.result).toContain('验收依据或失败原因');

    const auth = getToolPromptSurface('tool.http_fetch_auth', 'workflow');
    expect(auth.description).toContain('mode=match 提取内容');
  });

  it('可选参数若提供也必须是非空字符串', () => {
    const bundle = JSON.parse(JSON.stringify(getToolPromptBundle('tool.plugin_write')));
    bundle.model.parameters.exposes = 123;
    expect(validateToolPromptBundle('tool.plugin_write', bundle).some((error) =>
      error.includes('parameters.exposes 必须是非空字符串'),
    )).toBe(true);
  });

  it('动态工具模板仍由同一工具包完整提供并正确渲染', () => {
    const workflow = getToolPromptBundle('tool.run_workflow').model!;
    expect(Object.keys(workflow.templates ?? {}).sort()).toEqual([
      'debugHint', 'devHint', 'returnToLLMHint', 'skillIdChat', 'skillIdDev', 'toolDescription',
    ]);
    const json = getToolPromptSurface('tool.workflow_json', 'workflow', { method: 'select' });
    expect(json.description).toContain('宿主 JSON 算子：select');
    const kv = getToolPromptSurface('tool.kv.read', 'workflow', { domains: '域清单示例' });
    expect(kv.description).toContain('域清单示例');
  });

  it('web_fetch 和 web_cache_read 使用语义 ID，不依赖源码行号', () => {
    expect(getToolPromptBundle('tool.web_fetch').contractVersion).toBe(1);
    expect(getToolPromptBundle('tool.web_cache_read').contractVersion).toBe(1);
    expect(WEB_FETCH_TOOL.description).toContain('web_cache_read');
    expect(WEB_CACHE_READ_TOOL.description).toContain('match');
  });

  it('模型调用和工作流分别读取完整提示词包，参数 schema 保持一致', () => {
    const workflowFetch = withToolPromptSurface(WEB_FETCH_TOOL, 'tool.web_fetch', 'workflow');
    const workflowCache = withToolPromptSurface(WEB_CACHE_READ_TOOL, 'tool.web_cache_read', 'workflow');
    expect(WEB_FETCH_TOOL.description).toContain('预览只是一部分');
    expect(workflowFetch.description).toContain('工作流中抓取');
    expect(workflowFetch.description).not.toBe(WEB_FETCH_TOOL.description);
    expect(workflowFetch.parameters.required).toEqual(WEB_FETCH_TOOL.parameters.required);
    expect(workflowCache.description).toContain('工作流中读取');
    expect(workflowCache.parameters.required).toEqual(WEB_CACHE_READ_TOOL.parameters.required);
  });

  it('help 按需开放的通用原语同时声明 model 与 workflow 提示词表面', () => {
    const ids = [
      'tool.display', 'tool.navigate_to',
      'tool.kv.read', 'tool.kv.write', 'tool.kv.remove', 'tool.kv.list',
      'tool.kv.slice', 'tool.kv.query', 'tool.kv.blob',
      'tool.output_create', 'tool.output_append', 'tool.output_finalize', 'tool.format_convert',
    ];
    for (const id of ids) {
      const bundle = getToolPromptBundle(id);
      expect(bundle.model?.description).toBeTruthy();
      expect(bundle.workflow?.description).toBeTruthy();
      expect(validateToolPromptBundle(id, bundle)).toEqual([]);
    }
  });

  it('工作流原语实际使用 workflow 提示词表面', () => {
    const primitives = createBasicPrimitives({ proxyUrl: 'https://proxy.example', timeoutMs: 1000 });
    const fetch = primitives.find((item) => item.name === 'web_fetch');
    const cache = primitives.find((item) => item.name === 'web_cache_read');
    expect(fetch?.definition.description).toContain('工作流中抓取');
    expect(cache?.definition.description).toContain('工作流中读取');
    expect(fetch?.definition.description).not.toBe(WEB_FETCH_TOOL.description);
  });
});
