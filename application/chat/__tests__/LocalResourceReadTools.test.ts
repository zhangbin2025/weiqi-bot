import { describe, expect, it, vi } from 'vitest';
import { createLocalResourceReadToolKit, type LocalResourceReadDeps } from '../LocalResourceReadTools';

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

  function createKit() {
    const plugins = {
      list: vi.fn(async () => [localPlugin, onlinePlugin]),
      get: vi.fn(async (id: string) => id === localPlugin.id ? localPlugin : id === onlinePlugin.id ? onlinePlugin : null),
    };
    const skills = { list: vi.fn(async () => [localSkill, onlineSkill]) };
    const miniApps = {
      list: vi.fn(async () => [localApp.manifest, onlineApp.manifest]),
      get: vi.fn(async (id: string) => id === localApp.manifest.id ? localApp : id === onlineApp.manifest.id ? onlineApp : null),
      listFiles: vi.fn(async () => Object.keys(localApp.files)),
      readFile: vi.fn(async (_id: string, path: string) => localApp.files[path as keyof typeof localApp.files] ?? ''),
    };
    return { kit: createLocalResourceReadToolKit({ plugins, skills, miniApps } as unknown as LocalResourceReadDeps), plugins, skills, miniApps };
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

  it('reads mini app files but rejects online-installed mini apps', async () => {
    const { kit, miniApps } = createKit();
    const files = await kit.executors['local_miniapp_list_files']!(JSON.stringify({ id: 'my-miniapp' }));
    const file = await kit.executors['local_miniapp_read_file']!(JSON.stringify({ id: 'my-miniapp', path: 'scripts/app.js' }));

    expect(files.observation).toContain('scripts/app.js');
    expect(file.observation).toContain('console.log');
    await expect(kit.executors['local_miniapp_read_file']!(
      JSON.stringify({ id: 'online-miniapp', path: 'index.html' }),
    )).resolves.toMatchObject({ ok: false });
    expect(miniApps.readFile).toHaveBeenCalledTimes(1);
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
