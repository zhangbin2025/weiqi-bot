/** 稳定的工具提示词接口：一个工具作为一个完整覆盖单元。 */
export interface ToolPromptSurface {
  description: string;
  parameters: Record<string, string>;
  templates?: Record<string, string>;
}

export interface ToolPromptBundle {
  contractVersion: 1;
  model?: ToolPromptSurface;
  workflow?: ToolPromptSurface;
}

export interface ToolPromptContract {
  surfaces: readonly ('model' | 'workflow')[];
  parameters: readonly string[];
  optionalParameters?: readonly string[];
  templates?: readonly string[];
}

/** 宿主声明稳定工具接口形状，不依赖源码行号。 */
export const TOOL_PROMPT_CONTRACTS: Readonly<Record<string, ToolPromptContract>> = {
  'tool.help': { surfaces: ['model'], parameters: ['module'], templates: ['invalidJson', 'invalidObject', 'unknownModule', 'resultTitle', 'toolsOpened', 'toolsUnavailable', 'detail'] },
  'tool.web_fetch': { surfaces: ['model', 'workflow'], parameters: ['url', 'headers', 'storeOnly'] },
  'tool.web_cache_read': { surfaces: ['model', 'workflow'], parameters: ['url', 'mode', 'offset', 'length', 'pattern', 'flags', 'skip', 'limit', 'count', 'group', 'unique'] },
  'tool.web_read_pdf': { surfaces: ['model'], parameters: ['url', 'mode'] },
  'tool.web_read_image': { surfaces: ['model'], parameters: ['url'] },
  'tool.browser_capture': { surfaces: ['model', 'workflow'], parameters: ['url', 'waitFor', 'minEvents', 'holdMs', 'parts'] },
  'tool.browser_capture_read': { surfaces: ['model'], parameters: ['handle', 'part', 'mode', 'offset', 'length', 'pattern', 'flags', 'group', 'unique', 'skip', 'limit', 'count'] },
  'tool.browser_capture_list': { surfaces: ['model'], parameters: [] },
  'tool.memory_read': { surfaces: ['model'], parameters: ['query'] },
  'tool.memory_write': { surfaces: ['model'], parameters: ['content', 'mode'] },
  'tool.memory_clear': { surfaces: ['model'], parameters: [] },
  'tool.task_plan_save': { surfaces: ['model'], parameters: ['title', 'objective', 'analysis', 'steps', 'verification'] },
  'tool.task_plan_step_update': { surfaces: ['model'], parameters: ['stepId', 'status', 'result'] },
  'tool.task_resource_read': { surfaces: ['model'], parameters: ['taskId', 'mode', 'offset'] },
  'tool.display': { surfaces: ['model', 'workflow'], parameters: ['value', 'format', 'fields', 'note', 'fields.key', 'fields.label', 'fields.hrefKey'] },
  'tool.navigate_to': { surfaces: ['model', 'workflow'], parameters: ['path', 'label', 'query'] },
  'tool.http_fetch_auth': { surfaces: ['workflow'], parameters: ['url', 'secretKey'] },
  'tool.secret_prompt': { surfaces: ['workflow'], parameters: ['secretKey'] },
  'tool.kv.read': { surfaces: ['model', 'workflow'], parameters: ['domain', 'key'] },
  'tool.kv.write': { surfaces: ['model', 'workflow'], parameters: ['domain', 'key', 'value'] },
  'tool.kv.remove': { surfaces: ['model', 'workflow'], parameters: ['domain', 'key'] },
  'tool.kv.list': { surfaces: ['model', 'workflow'], parameters: ['domain', 'prefix'] },
  'tool.kv.slice': { surfaces: ['model', 'workflow'], parameters: ['domain', 'key', 'offset', 'length'] },
  'tool.kv.query': { surfaces: ['model', 'workflow'], parameters: ['domain', 'pattern', 'tags', 'skip', 'limit'] },
  'tool.kv.blob': { surfaces: ['model', 'workflow'], parameters: ['domain', 'key', 'action', 'args'] },
  'tool.output_create': { surfaces: ['model', 'workflow'], parameters: ['filename', 'format', 'title'] },
  'tool.output_append': { surfaces: ['model', 'workflow'], parameters: ['taskId', 'content'] },
  'tool.output_finalize': { surfaces: ['model', 'workflow'], parameters: ['taskId'] },
  'tool.format_convert': { surfaces: ['model', 'workflow'], parameters: ['sourceTaskId', 'targetFormat', 'filename', 'title'] },
  'tool.workflow_result_read': { surfaces: ['model'], parameters: ['resultId', 'mode', 'offset', 'length', 'pattern', 'flags', 'group', 'unique', 'skip', 'limit', 'count'] },
  'tool.run_workflow': { surfaces: ['model'], parameters: ['skillId', 'inputs', 'debug'], templates: ['toolDescription', 'skillIdChat', 'skillIdDev', 'debugHint', 'devHint', 'returnToLLMHint'] },
  'tool.storage.get': { surfaces: ['workflow'], parameters: ['domain', 'key'] },
  'tool.storage.set': { surfaces: ['workflow'], parameters: ['domain', 'key', 'value'] },
  'tool.storage.delete': { surfaces: ['workflow'], parameters: ['domain', 'key'] },
  'tool.workflow_json': { surfaces: ['workflow'], parameters: [], templates: ['parse', 'stringify', 'get', 'set', 'select', 'pluck', 'concat', 'unique', 'append', 'groupCount', 'sortBy', 'take', 'isEmpty', 'assert', 'flatten', 'toString'] },
  'tool.workflow_regex': { surfaces: ['workflow'], parameters: [], templates: ['match', 'extract', 'replace'] },
  'tool.output_operator_create': { surfaces: ['workflow'], parameters: ['filename', 'format', 'title'] },
  'tool.output_operator_append': { surfaces: ['workflow'], parameters: ['taskId', 'content', 'value'] },
  'tool.output_operator_finalize': { surfaces: ['workflow'], parameters: ['taskId'] },
  'tool.output_operator_markdown_to_html': { surfaces: ['workflow'], parameters: ['sourceTaskId', 'filename', 'title'] },
  'tool.skill_list': { surfaces: ['model'], parameters: [] },
  'tool.skill_rename': { surfaces: ['model'], parameters: ['fromId', 'newId'] },
  'tool.skill_write': { surfaces: ['model'], parameters: ['id', 'name', 'summary', 'routeHint', 'primitives', 'secrets', 'category', 'prompt', 'workflow', 'inputs', 'returnToLLM', 'llmProjection', 'llmProjection.keep'] },
  'tool.plugin_list': { surfaces: ['model'], parameters: [] },
  'tool.plugin_show': { surfaces: ['model'], parameters: ['artifactId', 'version'] },
  'tool.plugin_history': { surfaces: ['model'], parameters: ['artifactId'] },
  'tool.plugin_write': { surfaces: ['model'], parameters: ['code', 'artifactId', 'newId', 'intent', 'name', 'slug', 'feedback', 'pointId'], optionalParameters: ['exposes', 'smoke'] },
  'tool.plugin_debug': { surfaces: ['model'], parameters: ['artifactId', 'version', 'code', 'pointId'], optionalParameters: ['exposes', 'smoke', 'matches'] },
  'tool.plugin_toggle': { surfaces: ['model'], parameters: ['artifactId', 'enabled'] },
  'tool.plugin_delete': { surfaces: ['model'], parameters: ['artifactId'] },
  'tool.plugin_apply': { surfaces: ['model'], parameters: ['artifactId'] },
  'tool.plugin_rollback': { surfaces: ['model'], parameters: ['artifactId', 'version'] },
  'tool.plugin_rename': { surfaces: ['model'], parameters: ['artifactId', 'newId'] },
  'tool.miniapp_save': { surfaces: ['model'], parameters: ['manifest.id', 'manifest.version', 'html'], optionalParameters: ['manifest.category'] },
  'tool.miniapp_list': { surfaces: ['model'], parameters: [] },
  'tool.miniapp_list_files': { surfaces: ['model'], parameters: ['id'] },
  'tool.miniapp_read_file': { surfaces: ['model'], parameters: ['id', 'path'] },
  'tool.miniapp_write_file': { surfaces: ['model'], parameters: ['id', 'path', 'content'] },
  'tool.miniapp_delete_file': { surfaces: ['model'], parameters: ['id', 'path'] },
  'tool.miniapp_delete': { surfaces: ['model'], parameters: ['id'] },
  'tool.miniapp_debug_run': { surfaces: ['model'], parameters: ['id'] },
  'tool.miniapp_debug_read': { surfaces: ['model'], parameters: ['id'] },
  'tool.local_plugin_list': { surfaces: ['model'], parameters: [] },
  'tool.local_plugin_read': { surfaces: ['model'], parameters: ['id'], optionalParameters: ['offset', 'limit'] },
  'tool.local_skill_list': { surfaces: ['model'], parameters: [] },
  'tool.local_skill_read': { surfaces: ['model'], parameters: ['id'], optionalParameters: ['offset', 'limit'] },
  'tool.local_miniapp_list': { surfaces: ['model'], parameters: [] },
  'tool.local_miniapp_list_files': { surfaces: ['model'], parameters: ['id'], optionalParameters: ['offset', 'limit'] },
  'tool.local_miniapp_read_file': { surfaces: ['model'], parameters: ['id', 'path'], optionalParameters: ['offset', 'limit'] },
  // 兼容提示词插件使用下划线形式的工具接口 ID。
  'tool_local_plugin_list': { surfaces: ['model'], parameters: [] },
  'tool_local_plugin_read': { surfaces: ['model'], parameters: ['id'], optionalParameters: ['offset', 'limit'] },
  'tool_local_skill_list': { surfaces: ['model'], parameters: [] },
  'tool_local_skill_read': { surfaces: ['model'], parameters: ['id'], optionalParameters: ['offset', 'limit'] },
  'tool_local_miniapp_list': { surfaces: ['model'], parameters: [] },
  'tool_local_miniapp_list_files': { surfaces: ['model'], parameters: ['id'], optionalParameters: ['offset', 'limit'] },
  'tool_local_miniapp_read_file': { surfaces: ['model'], parameters: ['id', 'path'], optionalParameters: ['offset', 'limit'] },
};

export function validateToolPromptBundle(id: string, value: unknown): string[] {
  const contract = TOOL_PROMPT_CONTRACTS[id];
  if (!contract) return ['未知工具提示词接口：' + id];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [`${id} 必须是完整提示词包对象`];
  const bundle = value as Partial<ToolPromptBundle>;
  if (bundle.contractVersion !== 1) return [`${id} 的 contractVersion 必须为 1`];
  const errors: string[] = [];
  const rootKeys = Object.keys(value as Record<string, unknown>);
  for (const key of rootKeys) if (!['contractVersion', 'model', 'workflow'].includes(key)) errors.push(`${id}.${key} 不属于接口`);
  for (const surfaceName of ['model', 'workflow'] as const) {
    const surface = bundle[surfaceName];
    if (!contract.surfaces.includes(surfaceName)) {
      if (surface !== undefined) errors.push(id + '.' + surfaceName + ' 不属于接口');
      continue;
    }
    if (!surface || typeof surface !== 'object' || Array.isArray(surface)) {
      errors.push(`${id}.${surfaceName} 缺失`);
      continue;
    }
    const allowedSurfaceKeys = contract.templates
      ? ['description', 'parameters', 'templates']
      : ['description', 'parameters'];
    for (const key of Object.keys(surface)) {
      if (!allowedSurfaceKeys.includes(key)) errors.push(id + '.' + surfaceName + '.' + key + ' 不属于接口');
    }
    if (typeof surface.description !== 'string' || !surface.description.trim()) {
      errors.push(`${id}.${surfaceName}.description 缺失`);
    }
    const parameters = surface.parameters;
    if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) {
      errors.push(`${id}.${surfaceName}.parameters 缺失`);
      continue;
    }
    if (contract.templates) {
      const templates = surface.templates;
      if (!templates || typeof templates !== 'object' || Array.isArray(templates)) {
        errors.push(id + '.' + surfaceName + '.templates 缺失');
      } else {
        for (const name of contract.templates) {
          if (typeof templates[name] !== 'string' || !templates[name].trim()) {
            errors.push(id + '.' + surfaceName + '.templates.' + name + ' 缺失');
          }
        }
        for (const name of Object.keys(templates)) {
          if (!contract.templates.includes(name)) errors.push(id + '.' + surfaceName + '.templates.' + name + ' 不属于接口');
        }
      }
    } else if (surface.templates !== undefined) {
      errors.push(id + '.' + surfaceName + '.templates 不属于接口');
    }
    const actual = Object.keys(parameters);
    for (const name of contract.parameters) {
      if (typeof parameters[name] !== 'string' || !parameters[name].trim()) {
        errors.push(`${id}.${surfaceName}.parameters.${name} 缺失`);
      }
    }
    const allowedParameters = [...contract.parameters, ...(contract.optionalParameters ?? [])];
    for (const name of actual) {
      if (!allowedParameters.includes(name)) {
        errors.push(id + '.' + surfaceName + '.parameters.' + name + ' 不属于接口');
      } else if (typeof parameters[name] !== 'string' || !parameters[name].trim()) {
        errors.push(id + '.' + surfaceName + '.parameters.' + name + ' 必须是非空字符串');
      }
    }
  }
  return errors;
}

export function isToolPromptBundleId(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(TOOL_PROMPT_CONTRACTS, id);
}

/** 给提示词插件作者展示当前宿主的稳定接口目录，避免模型猜测 ID 或字段。 */
export function describeToolPromptContracts(): string {
  return Object.entries(TOOL_PROMPT_CONTRACTS).map(([id, contract]) => {
    const required = contract.parameters.join(', ') || '无';
    const optional = contract.optionalParameters?.length
      ? '; optional: ' + contract.optionalParameters.join(', ')
      : '';
    const templates = contract.templates?.length
      ? '; templates: ' + contract.templates.join(', ')
      : '';
    return '- ' + id + ' [' + contract.surfaces.join(' + ') + ']: parameters: ' + required + optional + templates;
  }).join('\n');
}
