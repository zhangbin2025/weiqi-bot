import { getPromptText } from '@application/prompt/PromptManager';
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
  const domainProperty = {
    type: 'string',
    get description() { return getPromptText('tool.desc.application.plugin.workflowstorageoperators.57'); },
  };
  const keyProperty = {
    type: 'string',
    get description() { return getPromptText('tool.desc.application.plugin.workflowstorageoperators.61'); },
  };

  return [
    operator(
      'storage.get',
      '读取已注册且可读的本地存储域。不存在的键返回 null；敏感域不可访问，宿主独占写入域仍可按既有策略读取。',
      { domain: domainProperty, key: keyProperty },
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
      '写入已注册、可读且允许模型写入的本地存储域；复用 KvService 的序列化与域配额策略。',
      {
        domain: domainProperty,
        key: keyProperty,
        value: { get description() { return getPromptText('tool.desc.application.plugin.workflowstorageoperators.85'); } },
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
      '删除已注册、可读且允许模型写入的本地存储键；重复删除结果不变。',
      { domain: domainProperty, key: keyProperty },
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
