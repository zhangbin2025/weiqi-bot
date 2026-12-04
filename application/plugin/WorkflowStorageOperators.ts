import { getToolPromptSurface } from '@application/prompt/ToolPromptBundles';
/**
 * Workflow-only storage operators backed by the existing KvService.
 *
 * They are deliberately not SkillPrimitives: LLM continues to use kv_read /
 * kv_write / kv_delete, while Workflow calls this thin host adapter.
 */
import type { OperatorSpec } from '@domain/plugin/types';
import { KV_KEY_RE, type KvService } from '@application/skill/kv/KvService';

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${key} 必须是非空字符串`);
  }
  return value;
}

function resolveReadableDomain(kv: KvService, name: string): void {
  const domain = kv.domains().find((item) => item.name === name);
  if (!domain) throw new Error(`未知存储域：${name}`);
  if (domain.visibility !== 'readable') {
    throw new Error(`存储域 ${name} 不允许 Workflow 读取`);
  }
}

function operator(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
  idempotent: boolean,
  run: (args: Record<string, unknown>) => Promise<unknown>,
): OperatorSpec {
  return {
    name,
    description,
    kind: 'io',
    idempotent,
    inputSchema: {
      type: 'object',
      properties,
      required,
      additionalProperties: false,
    },
    outputSchema: {},
    run: async (args) => ({ value: await run(args) }),
  };
}

/**
 * Reuse KvService's existing domain policy, key validation, serialization,
 * physical-key mapping and storage driver. No separate storage implementation.
 */
export function createWorkflowStorageOperators(kv: KvService): OperatorSpec[] {
  const domainProperty = (id: string) => ({
    type: 'string',
    get description() { return getToolPromptSurface(id, 'workflow').parameters['domain']; },
  });
  const keyProperty = (id: string) => ({
    type: 'string',
    get description() { return getToolPromptSurface(id, 'workflow').parameters['key']; },
  });

  return [
    operator(
      'storage.get',
      getToolPromptSurface('tool.storage.get', 'workflow').description,
      { domain: domainProperty('tool.storage.get'), key: keyProperty('tool.storage.get') },
      ['domain', 'key'],
      true,
      async (args) => {
        const domain = requiredString(args, 'domain');
        const key = requiredString(args, 'key');
        resolveReadableDomain(kv, domain);
        if (!KV_KEY_RE.test(key)) throw new Error('key 不合法');
        return kv.readRaw(domain, key);
      },
    ),
    operator(
      'storage.set',
      getToolPromptSurface('tool.storage.set', 'workflow').description,
      {
        domain: domainProperty('tool.storage.set'),
        key: keyProperty('tool.storage.set'),
        value: { get description() { return getToolPromptSurface('tool.storage.set', 'workflow').parameters['value']; } },
      },
      ['domain', 'key', 'value'],
      false,
      async (args) => {
        const domain = requiredString(args, 'domain');
        const key = requiredString(args, 'key');
        resolveReadableDomain(kv, domain);
        const result = await kv.execute('write', { domain, key, value: args['value'] });
        if (!result.ok) throw new Error(result.detail || result.observation || '存储写入失败');
        return args['value'];
      },
    ),
    operator(
      'storage.delete',
      getToolPromptSurface('tool.storage.delete', 'workflow').description,
      { domain: domainProperty('tool.storage.delete'), key: keyProperty('tool.storage.delete') },
      ['domain', 'key'],
      true,
      async (args) => {
        const domain = requiredString(args, 'domain');
        const key = requiredString(args, 'key');
        resolveReadableDomain(kv, domain);
        const result = await kv.execute('remove', { domain, key });
        if (!result.ok) throw new Error(result.detail || result.observation || '存储删除失败');
        return true;
      },
    ),
  ];
}
