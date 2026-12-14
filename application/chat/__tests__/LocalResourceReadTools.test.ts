import { describe, expect, it, vi } from 'vitest';
import {
  createLocalResourceReadToolKit, createResourceChunk, type LocalResourceReadDeps,
} from '../LocalResourceReadTools';

describe('createLocalResourceReadToolKit', () => {
  const localPlugin = {
    id: 'custom-rank', name: '自建排名插件', pointId: 'ranking', version: 2,
    enabled: false, origin: 'llm', intent: '计算排名', code: 'export function rank() {}',
    spec: { input: {}, output: {} }, createdAt: 1, updatedAt: 2, history: [],
  };
  const onlinePlugin = { ...localPlugin, id: 'online-rank', catalogRef: { registryUrl: 'https://assets.test', resourceId: 'ranking.online' } };
  const localSkill = {
    recipe: { id: 'user.my-skill', name: '自建技能', version: 3, summary: '本地技能', primitives: [], prompt: 'skill prompt' },
    enabled: true, source: 'custom' as const, updatedAt: 3,
  };
  const onlineSkill = {
    recipe: { ...localSkill.recipe, id: 'online.skill', name: '在线技能' },
    enabled: true, source: 'online' as const, updatedAt: 4,
  };
  const localApp = {
    manifest: { id: 'my-miniapp', name: '自建小程序', description: '本地项目', version: '1.0.0', entry: 'index.html' as const },
    html: '<main>local</main>',
    files: { 'index.html': '<main>local</main>', 'scripts/app.js': 'console.log("local")' },
    createdAt: 1, updatedAt: 2,
  };
  const onlineApp = {
    ...localApp,
    manifest: { ...localApp.manifest, id: 'online-miniapp', name: '在线小程序' },
    catalogRef: { registryUrl: 'https://assets.test', resourceId: 'online-miniapp' },
  };

  function createKit(large = false) {
    const plugins = {
      list: vi.fn(async () => [localPlugin, onlinePlugin]),
      get: vi.fn(async (id: string) => id === localPlugin.id
        ? { ...localPlugin, code: large ? 'plugin源码🙂\\n'.repeat(2_000) : localPlugin.code }
        : id === onlinePlugin.id ? onlinePlugin : null),
    };
    const skills = {
      list: vi.fn(async () => [
        { ...localSkill, recipe: { ...localSkill.recipe, prompt: large ? '技能说明\\\\🙂\n'.repeat(2_000) : localSkill.recipe.prompt } },
        onlineSkill,
      ]),
    };
    const miniApps = {
      list: vi.fn(async () => [localApp.manifest, onlineApp.manifest]),
      get: vi.fn(async (id: string) => id === localApp.manifest.id
        ? { ...localApp, files: { ...localApp.files, 'scripts/app.js': large ? 'console.log("🙂\\\\");\n'.repeat(2_000) : localApp.files['scripts/app.js'] } }
        : id === onlineApp.manifest.id ? onlineApp : null),
      listFiles: vi.fn(async () => Object.keys(localApp.files)),
      readFile: vi.fn(async (_id: string, path: string) => {
        const content = large ? 'console.log("🙂\\\\");\n'.repeat(2_000) : localApp.files[path as keyof typeof localApp.files];
        return content ?? '';
      }),
    };
    return {
      kit: createLocalResourceReadToolKit({ plugins, skills, miniApps } as unknown as LocalResourceReadDeps),
      plugins, skills, miniApps,
    };
  }

  async function readAll(
    execute: (args: string) => Promise<{ observation: string; ok: boolean }>,
    args: Record<string, unknown>,
  ): Promise<string> {
    let offset = 0;
    let combined = '';
    for (;;) {
      const outcome = await execute(JSON.stringify({ ...args, offset }));
      expect(outcome.ok).toBe(true);
      const chunk = JSON.parse(outcome.observation) as {
        content: string; offset: number; nextOffset: number; hasMore: boolean; totalLength: number;
      };
      expect(chunk.offset).toBe(offset);
      combined += chunk.content;
      if (!chunk.hasMore) {
        expect(chunk.nextOffset).toBe(chunk.totalLength);
        break;
      }
      expect(chunk.nextOffset).toBeGreaterThan(offset);
      offset = chunk.nextOffset;
    }
    return combined;
  }

  it('only lists self-created plugins, skills and mini apps', async () => {
    const { kit } = createKit();
    const pluginList = await kit.executors['local_plugin_list']!('{}');
    const skillList = await kit.executors['local_skill_list']!('{}');
    const appList = await kit.executors['local_miniapp_list']!('{}');

    expect(pluginList.observation).toContain('custom-rank');
    expect(pluginList.observation).not.toContain('online-rank');
    expect(skillList.observation).toContain('user.my-skill');
    expect(skillList.observation).not.toContain('online.skill');
    expect(appList.observation).toContain('my-miniapp');
    expect(appList.observation).not.toContain('online-miniapp');
  });

  it('reads full custom plugin and skill definitions on demand', async () => {
    const { kit } = createKit();
    const plugin = await kit.executors['local_plugin_read']!(JSON.stringify({ id: 'custom-rank' }));
    const skill = await kit.executors['local_skill_read']!(JSON.stringify({ id: 'user.my-skill' }));

    expect(plugin.observation).toContain('export function rank()');
    expect(skill.observation).toContain('skill prompt');
    await expect(kit.executors['local_plugin_read']!(JSON.stringify({ id: 'online-rank' })))
      .resolves.toMatchObject({ ok: false });
    await expect(kit.executors['local_skill_read']!(JSON.stringify({ id: 'online.skill' })))
      .resolves.toMatchObject({ ok: false });
  });

  it('reads mini app files and reports file lengths but rejects online-installed mini apps', async () => {
    const { kit, miniApps } = createKit();
    const files = await kit.executors['local_miniapp_list_files']!(JSON.stringify({ id: 'my-miniapp' }));
    const file = await kit.executors['local_miniapp_read_file']!(JSON.stringify({ id: 'my-miniapp', path: 'scripts/app.js' }));

    expect(files.observation).toContain('scripts/app.js');
    expect(files.observation).toContain('totalLength');
    expect(file.observation).toContain('console.log');
    await expect(kit.executors['local_miniapp_read_file']!(
      JSON.stringify({ id: 'online-miniapp', path: 'index.html' }),
    )).resolves.toMatchObject({ ok: false });
    expect(miniApps.listFiles).toHaveBeenCalledTimes(1);
    expect(miniApps.readFile).toHaveBeenCalledTimes(1);
  });

  it('reassembles large plugin, skill and mini-app source without losing characters', async () => {
    const { kit } = createKit(true);
    const pluginText = await readAll(kit.executors['local_plugin_read']!, { id: 'custom-rank' });
    const skillText = await readAll(kit.executors['local_skill_read']!, { id: 'user.my-skill' });
    const appText = await readAll(kit.executors['local_miniapp_read_file']!, {
      id: 'my-miniapp', path: 'scripts/app.js',
    });

    expect(JSON.parse(pluginText).code).toBe('plugin源码🙂\\n'.repeat(2_000));
    expect(JSON.parse(skillText).recipe.prompt).toBe('技能说明\\\\🙂\n'.repeat(2_000));
    expect(appText).toBe('console.log("🙂\\\\");\n'.repeat(2_000));
  });

  it('keeps every serialized observation below the ToolLoop clipping limit', () => {
    const source = ('\\\\\\n🙂中文\t'.repeat(3_000));
    let offset = 0;
    while (offset < source.length) {
      const chunk = createResourceChunk(source, offset);
      expect(JSON.stringify(chunk).length).toBeLessThanOrEqual(6_500);
      expect(source.slice(offset, chunk.nextOffset)).toBe(chunk.content);
      offset = chunk.nextOffset;
    }
    expect(offset).toBe(source.length);
  });

  it('rejects invalid offsets and limits and never splits a surrogate pair', () => {
    expect(() => createResourceChunk('abc', -1)).toThrow(/offset/);
    expect(() => createResourceChunk('abc', 4)).toThrow(/offset/);
    expect(() => createResourceChunk('abc', 0, 0)).toThrow(/limit/);
    const tinyEmoji = createResourceChunk('🙂x', 0, 1);
    expect(tinyEmoji.content).toBe('🙂');
    expect(tinyEmoji.nextOffset).toBe(2);
    expect(() => createResourceChunk('a🙂b', 2, 1)).toThrow(/代理项中间/);
    const source = 'a🙂b';
    const first = createResourceChunk(source, 0, 2);
    expect(first.content).toBe('a');
    const second = createResourceChunk(source, first.nextOffset, 2);
    expect(second.content).toBe('🙂');
    const third = createResourceChunk(source, second.nextOffset, 2);
    expect(third.content).toBe('b');
    expect(first.content + second.content + third.content).toBe(source);
  });

  it('exposes read operations only and marks them as preparatory', async () => {
    const { kit } = createKit();
    expect(kit.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining([
      'local_plugin_list', 'local_plugin_read',
      'local_skill_list', 'local_skill_read',
      'local_miniapp_list', 'local_miniapp_list_files', 'local_miniapp_read_file',
    ]));
    expect(kit.tools.every((tool) => !/(write|delete|toggle|execute|run)/i.test(tool.name))).toBe(true);
    for (const execute of Object.values(kit.executors)) {
      const outcome = await execute('{}');
      expect(outcome.preparatory).toBe(true);
    }
  });
});
