import { describe, expect, it } from 'vitest';
import { WEB_FETCH_TOOL } from '../../chat/WebFetchTool';
import { WEB_CACHE_READ_TOOL } from '../../chat/WebFetchCache';
import { createBasicPrimitives } from '../../skill/primitives/BasicPrimitives';
import { getToolPromptBundle, getToolPromptSurface, withToolPromptSurface } from '../ToolPromptBundles';
import { validateToolPromptBundle } from '../ToolPromptContract';

describe('稳定工具提示词包', () => {
  it('本轮迁移的每个工具提示词包都完整符合宿主接口', () => {
    const ids = [
      'tool.web_fetch', 'tool.web_cache_read', 'tool.web_read_pdf', 'tool.web_read_image',
      'tool.browser_capture', 'tool.browser_capture_read', 'tool.browser_capture_list',
      'tool.memory_read', 'tool.memory_write', 'tool.memory_clear',
      'tool.task_plan_save', 'tool.task_plan_step_update', 'tool.display', 'tool.navigate_to',
      'tool.http_fetch_auth', 'tool.secret_prompt', 'tool.asset_export', 'tool.github_publish_file',
      'tool.kv.read', 'tool.kv.write', 'tool.kv.remove', 'tool.kv.list', 'tool.kv.slice', 'tool.kv.query', 'tool.kv.blob',
      'tool.output_create', 'tool.output_append', 'tool.output_finalize', 'tool.format_convert',
      'tool.workflow_result_read', 'tool.run_workflow', 'tool.storage.get', 'tool.storage.set', 'tool.storage.delete',
      'tool.skill_list', 'tool.skill_rename', 'tool.skill_write',
      'tool.plugin_list', 'tool.plugin_show', 'tool.plugin_history', 'tool.plugin_write', 'tool.plugin_debug',
      'tool.plugin_toggle', 'tool.plugin_delete', 'tool.plugin_apply', 'tool.plugin_rollback', 'tool.plugin_rename',
      'tool.workflow_json', 'tool.workflow_regex', 'tool.output_operator_create', 'tool.output_operator_append',
      'tool.output_operator_finalize', 'tool.output_operator_markdown_to_html',
    ];
    for (const id of ids) expect(getToolPromptBundle(id), id).toBeTruthy();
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

  it('工作流原语实际使用 workflow 提示词表面', () => {
    const primitives = createBasicPrimitives({ proxyUrl: 'https://proxy.example', timeoutMs: 1000 });
    const fetch = primitives.find((item) => item.name === 'web_fetch');
    const cache = primitives.find((item) => item.name === 'web_cache_read');
    expect(fetch?.definition.description).toContain('工作流中抓取');
    expect(cache?.definition.description).toContain('工作流中读取');
    expect(fetch?.definition.description).not.toBe(WEB_FETCH_TOOL.description);
  });
});
