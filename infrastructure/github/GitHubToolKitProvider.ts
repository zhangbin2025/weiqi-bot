import type { ModelToolDefinition } from '@application/model/IModelGateway';
import type { ToolKit, ToolOutcome } from '@application/chat/ToolLoop';
import type { KvService } from '@application/skill/kv/KvService';

export const GITHUB_TOKEN_KEY = 'github_access_token';
const GITHUB_ENABLED_KEY = 'weiqi.github.enabled';
const API_ROOT = 'https://api.github.com';

export interface GitHubPluginConfig {
  enabled: boolean;
}

function localStorageOrUndefined(): Storage | undefined {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage; }
  catch { return undefined; }
}

export function loadGitHubPluginConfig(): GitHubPluginConfig {
  return { enabled: localStorageOrUndefined()?.getItem(GITHUB_ENABLED_KEY) === 'true' };
}

export function saveGitHubPluginConfig(config: GitHubPluginConfig): void {
  const storage = localStorageOrUndefined();
  if (!storage) throw new Error('当前环境无法保存 GitHub 插件配置');
  storage.setItem(GITHUB_ENABLED_KEY, String(config.enabled));
}

type JsonRecord = Record<string, unknown>;
type FetchLike = typeof fetch;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseArgs(argsJson: string): JsonRecord {
  let value: unknown;
  try { value = JSON.parse(argsJson) as unknown; }
  catch { throw new Error('GitHub 工具参数不是有效 JSON'); }
  if (!isRecord(value)) throw new Error('GitHub 工具参数必须是 JSON 对象');
  return value;
}

function requiredString(args: JsonRecord, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) throw new Error(key + ' 必须是非空字符串');
  return value.trim();
}

function optionalString(args: JsonRecord, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new Error(key + ' 必须是字符串');
  return value;
}

function repositoryPath(value: string): string {
  const parts = value.split('/');
  if (parts.length !== 2 || parts.some((part) => !/^[A-Za-z0-9_.-]+$/.test(part))) {
    throw new Error('repository 必须是 owner/repo 格式');
  }
  return parts.map(encodeURIComponent).join('/');
}

function encodePath(value: string): string {
  if (!value || value.startsWith('/') || value.split('/').some((part) => part === '.' || part === '..' || !part)) {
    throw new Error('path 必须是仓库内的相对路径');
  }
  return value.split('/').map(encodeURIComponent).join('/');
}

function encodeRef(value: string): string {
  if (!value.trim() || value.startsWith('-')) throw new Error('分支或 Commit ref 无效');
  return encodeURIComponent(value);
}

function toBase64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  }
  return btoa(binary);
}

function fromBase64Utf8(value: string): string {
  const normalized = value.replace(/\s/g, '');
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

class GitHubRestClient {
  constructor(private readonly token: string, private readonly fetcher: FetchLike) {}

  async request<T = unknown>(
    method: string,
    path: string,
    query?: Record<string, string | number | boolean | undefined>,
    body?: unknown,
  ): Promise<T> {
    if (!path.startsWith('/')) throw new Error('GitHub API path 必须以 / 开头');
    const url = new URL(API_ROOT + path);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const response = await this.fetcher(url.toString(), {
      method,
      credentials: 'omit',
      cache: 'no-store',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + this.token,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    let data: unknown = null;
    if (text) {
      try { data = JSON.parse(text) as unknown; }
      catch { data = text; }
    }
    if (!response.ok) {
      const message = isRecord(data) && typeof data['message'] === 'string'
        ? data['message'] : response.statusText || '请求失败';
      throw new Error('GitHub API ' + response.status + ': ' + message);
    }
    return data as T;
  }
}

interface GitHubTextEdit { old_text: string; new_text: string; }
interface GitHubChange {
  path: string; action: 'upsert' | 'delete' | 'patch';
  content?: string; base_sha?: string; edits?: GitHubTextEdit[];
}
async function readGitHubFile(client: GitHubRestClient, repo: string, path: string, ref?: string): Promise<{ sha: string; content: string; size: number }> {
  const file = await client.request<JsonRecord>('GET', '/repos/' + repo + '/contents/' + encodePath(path), ref ? { ref } : undefined);
  if (!isRecord(file) || file['type'] === 'dir' || typeof file['sha'] !== 'string') throw new Error('目标不是可读取的仓库文件：' + path);
  const size = typeof file['size'] === 'number' ? file['size'] : 0;
  if (typeof file['content'] === 'string' && file['encoding'] === 'base64') return { sha: file['sha'], content: fromBase64Utf8(file['content']), size };
  if (size === 0) return { sha: file['sha'], content: '', size };
  const blob = await client.request<JsonRecord>('GET', '/repos/' + repo + '/git/blobs/' + encodeRef(file['sha']));
  if (blob['encoding'] !== 'base64' || typeof blob['content'] !== 'string') throw new Error('GitHub 未返回可解码的文件 Blob：' + path);
  return { sha: file['sha'], content: fromBase64Utf8(blob['content']), size };
}
function applyGitHubTextEdits(content: string, edits: GitHubTextEdit[]): string {
  if (!Array.isArray(edits) || edits.length === 0) throw new Error('edits 必须是非空数组');
  let result = content;
  for (let index = 0; index < edits.length; index += 1) {
    const edit = edits[index];
    if (!edit || typeof edit.old_text !== 'string' || !edit.old_text.length || typeof edit.new_text !== 'string') {
      throw new Error('edits[' + index + '] 必须包含非空 old_text 和字符串 new_text');
    }
    const first = result.indexOf(edit.old_text);
    if (first < 0) throw new Error('补丁锚点未找到：edits[' + index + ']');
    if (result.indexOf(edit.old_text, first + edit.old_text.length) >= 0) throw new Error('补丁锚点不唯一：edits[' + index + ']；请增加上下文后再提交');
    result = result.slice(0, first) + edit.new_text + result.slice(first + edit.old_text.length);
  }
  return result;
}
async function commitGitHubChanges(client: GitHubRestClient, repo: string, branch: string, message: string, changes: GitHubChange[]): Promise<JsonRecord> {
  const refPath = '/repos/' + repo + '/git/ref/heads/' + encodeRef(branch);
  const ref = await client.request<JsonRecord>('GET', refPath);
  const parentSha = isRecord(ref['object']) && typeof ref['object']['sha'] === 'string' ? ref['object']['sha'] : '';
  if (!parentSha) throw new Error('无法读取目标分支当前 SHA');
  const parent = await client.request<JsonRecord>('GET', '/repos/' + repo + '/git/commits/' + parentSha);
  const baseTreeSha = isRecord(parent['tree']) && typeof parent['tree']['sha'] === 'string' ? parent['tree']['sha'] : '';
  if (!baseTreeSha) throw new Error('无法读取目标分支基础 Tree');
  const treeEntries = await Promise.all(changes.map(async (change) => {
    const entry: JsonRecord = { path: change.path, mode: '100644', type: 'blob' };
    if (change.action === 'delete') { entry['sha'] = null; return entry; }
    let content = change.content;
    if (change.action === 'patch') {
      const current = await readGitHubFile(client, repo, change.path, branch);
      if (!change.base_sha || current.sha !== change.base_sha) throw new Error('文件版本已变化：' + change.path + '；请重新读取文件并基于最新 SHA 生成补丁');
      content = applyGitHubTextEdits(current.content, change.edits ?? []);
    }
    if (typeof content !== 'string') throw new Error('缺少文件内容：' + change.path);
    const blob = await client.request<JsonRecord>('POST', '/repos/' + repo + '/git/blobs', undefined, { content, encoding: 'utf-8' });
    if (typeof blob['sha'] !== 'string') throw new Error('创建 Blob 失败：' + change.path);
    entry['sha'] = blob['sha'];
    return entry;
  }));
  const tree = await client.request<JsonRecord>('POST', '/repos/' + repo + '/git/trees', undefined, { base_tree: baseTreeSha, tree: treeEntries });
  if (typeof tree['sha'] !== 'string') throw new Error('创建 Tree 失败');
  const commit = await client.request<JsonRecord>('POST', '/repos/' + repo + '/git/commits', undefined, { message, tree: tree['sha'], parents: [parentSha] });
  if (typeof commit['sha'] !== 'string') throw new Error('创建 Commit 失败');
  // 非强制更新：如果分支在读取后前进，旧 parent 的提交不会覆盖新 HEAD。
  await client.request('PATCH', '/repos/' + repo + '/git/refs/heads/' + encodeRef(branch), undefined, { sha: commit['sha'], force: false });
  return { commit_sha: commit['sha'], parent_sha: parentSha, changed_files: changes.map(({ path, action }) => ({ path, action })) };
}
function success(value: unknown, detail: string, preparatory = false): ToolOutcome {
  return {
    observation: JSON.stringify(value),
    ok: true,
    detail,
    ...(preparatory ? { preparatory: true } : {}),
  };
}

function failure(error: unknown, detail: string): ToolOutcome {
  return {
    observation: error instanceof Error ? error.message : String(error),
    ok: false,
    detail,
  };
}

const githubGetTool: ModelToolDefinition = {
  name: 'github_get',
  description: '读取 GitHub 仓库信息、文件内容或 Commit 详情。',
  parameters: {
    type: 'object', additionalProperties: false,
    properties: {
      action: { type: 'string', enum: ['repository', 'file', 'commit'], description: '读取类型。' },
      repository: { type: 'string', description: '仓库，格式 owner/repo。' },
      path: { type: 'string', description: '读取文件时的仓库相对路径。' },
      ref: { type: 'string', description: '文件读取使用的分支、标签或 Commit；省略时使用默认分支。' },
      sha: { type: 'string', description: '读取 Commit 时的 SHA 或 ref。' },
      start_line: { type: 'integer', minimum: 1, description: '文件读取可选的起始行（1-based）；只返回指定范围，SHA 仍对应完整文件。' },
      end_line: { type: 'integer', minimum: 1, description: '文件读取可选的结束行（1-based，包含该行）。' },
    },
    required: ['action', 'repository'],
  },
};

const githubListTool: ModelToolDefinition = {
  name: 'github_list',
  description: '列出 GitHub 仓库目录内容、分支或 Commit 历史；使用 page/per_page 分页。',
  parameters: {
    type: 'object', additionalProperties: false,
    properties: {
      action: { type: 'string', enum: ['contents', 'branches', 'commits', 'workflow_runs'], description: '列表类型。' },
      repository: { type: 'string', description: '仓库，格式 owner/repo。' },
      path: { type: 'string', description: 'contents 类型可选的目录路径，根目录省略。' },
      ref: { type: 'string', description: 'contents 类型的分支或 Commit。' },
      page: { type: 'integer', minimum: 1, description: '页码，默认 1。' },
      per_page: { type: 'integer', minimum: 1, maximum: 100, description: '每页数量，默认 30，最大 100。' },
    },
    required: ['action', 'repository'],
  },
};

const githubCompareTool: ModelToolDefinition = {
  name: 'github_compare',
  description: '比较同一仓库的两个分支、标签或 Commit，返回提交概况、文件变更统计和 Diff。',
  parameters: {
    type: 'object', additionalProperties: false,
    properties: {
      repository: { type: 'string', description: '仓库，格式 owner/repo。' },
      base: { type: 'string', description: '基准分支、标签或 Commit。' },
      head: { type: 'string', description: '待比较分支、标签或 Commit。' },
    },
    required: ['repository', 'base', 'head'],
  },
};

const githubWriteTool: ModelToolDefinition = {
  name: 'github_write',
  description: '创建、完整更新、局部补丁更新、删除仓库文件，或创建分支。patch 只需提交精确文本锚点和读取时的 base_sha；插件在服务端读取并重建完整文件。',
  parameters: {
    type: 'object', additionalProperties: false,
    properties: {
      action: { type: 'string', enum: ['create', 'update', 'patch', 'delete', 'create_branch'], description: '写入类型。' },
      repository: { type: 'string', description: '仓库，格式 owner/repo。' },
      path: { type: 'string', description: '文件的仓库相对路径。' },
      content: { type: 'string', description: '创建或更新文件时的完整 UTF-8 内容。' },
      message: { type: 'string', description: 'Commit message。' },
      branch: { type: 'string', description: '文件操作目标分支；省略时使用默认分支。创建分支时是新分支名。' },
      sha: { type: 'string', description: '完整更新/删除文件时当前文件 blob SHA。' },
      base_sha: { type: 'string', description: 'patch 必填：github_get 返回的完整文件 blob SHA，用于防止基于旧版本修改。' },
      edits: { type: 'array', description: 'patch 必填：按顺序应用的精确文本替换；每个 old_text 在当时文件内容中必须唯一。', items: { type: 'object', additionalProperties: false, properties: { old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['old_text', 'new_text'] } },
      from: { type: 'string', description: '创建分支时使用的起始分支、标签或 Commit；默认分支省略。' },
    },
    required: ['action', 'repository'],
  },
};

const githubDeleteBranchTool: ModelToolDefinition = {
  name: 'github_delete_branch',
  description: '删除 GitHub 仓库中的普通分支。必须明确提供 branch；默认分支受保护，不能删除。',
  parameters: {
    type: 'object', additionalProperties: false,
    properties: {
      repository: { type: 'string', description: '仓库，格式 owner/repo。' },
      branch: { type: 'string', description: '要删除的分支名称，不含 refs/heads/。' },
    },
    required: ['repository', 'branch'],
  },
};

const githubCommitTool: ModelToolDefinition = {
  name: 'github_commit',
  description: '将多个文件变更组织为同一个 Git Commit，并安全更新指定远程分支（REST API 方式推送）。',
  parameters: {
    type: 'object', additionalProperties: false,
    properties: {
      repository: { type: 'string', description: '仓库，格式 owner/repo。' },
      branch: { type: 'string', description: '目标分支。' },
      message: { type: 'string', description: 'Commit message。' },
      changes: {
        type: 'array',
        description: '文件变更列表。upsert 提供完整 content；patch 提供 base_sha 和 edits，由插件服务端读取、校验并修改完整文件；delete 删除文件。',
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            path: { type: 'string' },
            action: { type: 'string', enum: ['upsert', 'patch', 'delete'] },
            content: { type: 'string' },
            base_sha: { type: 'string', description: 'patch 必填：目标文件当前 blob SHA。' },
            edits: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['old_text', 'new_text'] } },
          },
          required: ['path', 'action'],
        },
      },
    },
    required: ['repository', 'branch', 'message', 'changes'],
  },
};

export function createGitHubToolKit(token: string, fetcher: FetchLike = globalThis.fetch.bind(globalThis)): ToolKit {
  const client = new GitHubRestClient(token, fetcher);
  const tools = [githubGetTool, githubListTool, githubCompareTool, githubWriteTool, githubDeleteBranchTool, githubCommitTool];
  const executors: ToolKit['executors'] = {
    github_get: async (argsJson): Promise<ToolOutcome> => {
      try {
        const args = parseArgs(argsJson);
        const repo = repositoryPath(requiredString(args, 'repository'));
        const action = requiredString(args, 'action');
        if (action === 'repository') {
          return success(await client.request('GET', '/repos/' + repo), '读取仓库信息', true);
        }
        if (action === 'file') {
          const ref = optionalString(args, 'ref');
          const file = await readGitHubFile(client, repo, requiredString(args, 'path'), ref);
          const startLine = args['start_line'] === undefined ? undefined : args['start_line'];
          const endLine = args['end_line'] === undefined ? undefined : args['end_line'];
          if (startLine !== undefined && (!Number.isInteger(startLine) || (startLine as number) < 1)) throw new Error('start_line 必须是大于 0 的整数');
          if (endLine !== undefined && (!Number.isInteger(endLine) || (endLine as number) < 1)) throw new Error('end_line 必须是大于 0 的整数');
          if (startLine !== undefined && endLine !== undefined && (startLine as number) > (endLine as number)) throw new Error('start_line 不能大于 end_line');
          const lines = file.content.split('\n');
          const from = (typeof startLine === 'number' ? startLine : 1) - 1;
          const to = typeof endLine === 'number' ? endLine : lines.length;
          if (from >= lines.length || to > lines.length) throw new Error('读取行范围超出文件范围');
          const content = startLine === undefined && endLine === undefined ? file.content : lines.slice(from, to).join('\n');
          return success({
            path: requiredString(args, 'path'), sha: file.sha, size: file.size,
            encoding: 'utf-8', content, total_lines: lines.length,
            ...(startLine !== undefined || endLine !== undefined ? { line_range: { start: from + 1, end: to } } : {}),
          }, '读取仓库文件', true);
        }
        if (action === 'commit') {
          const sha = encodeRef(requiredString(args, 'sha'));
          return success(await client.request('GET', '/repos/' + repo + '/commits/' + sha), '读取 Commit 详情', true);
        }
        throw new Error('action 只能是 repository、file 或 commit');
      } catch (error) { return failure(error, 'GitHub 读取失败'); }
    },

    github_list: async (argsJson): Promise<ToolOutcome> => {
      try {
        const args = parseArgs(argsJson);
        const repo = repositoryPath(requiredString(args, 'repository'));
        const action = requiredString(args, 'action');
        const page = typeof args['page'] === 'number' ? args['page'] : 1;
        const perPage = typeof args['per_page'] === 'number' ? args['per_page'] : 30;
        if (!Number.isInteger(page) || page < 1) throw new Error('page 必须是正整数');
        if (!Number.isInteger(perPage) || perPage < 1 || perPage > 100) throw new Error('per_page 必须在 1 到 100 之间');
        const query: Record<string, string | number> = { page, per_page: perPage };
        let path: string;
        if (action === 'contents') {
          const directory = optionalString(args, 'path');
          path = '/repos/' + repo + '/contents' + (directory ? '/' + encodePath(directory) : '');
          const ref = optionalString(args, 'ref');
          if (ref) query['ref'] = ref;
        } else if (action === 'branches') {
          path = '/repos/' + repo + '/branches';
        } else if (action === 'commits') {
          path = '/repos/' + repo + '/commits';
          const ref = optionalString(args, 'ref');
          if (ref) query['sha'] = ref;
        } else if (action === 'workflow_runs') {
          path = '/repos/' + repo + '/actions/runs';
        } else {
          throw new Error('action 只能是 contents、branches 或 commits');
        }
        return success(await client.request('GET', path, query), '列出 GitHub 仓库资源', true);
      } catch (error) { return failure(error, 'GitHub 列表读取失败'); }
    },

    github_compare: async (argsJson): Promise<ToolOutcome> => {
      try {
        const args = parseArgs(argsJson);
        const repo = repositoryPath(requiredString(args, 'repository'));
        const base = encodeRef(requiredString(args, 'base'));
        const head = encodeRef(requiredString(args, 'head'));
        const result = await client.request<JsonRecord>('GET', '/repos/' + repo + '/compare/' + base + '...' + head);
        const files = Array.isArray(result['files']) ? result['files'].map((item) => {
          if (!isRecord(item)) return item;
          const patch = typeof item['patch'] === 'string' ? item['patch'] : undefined;
          return { ...item, ...(patch && patch.length > 12000 ? { patch: patch.slice(0, 12000) + '\n…[Diff 已截断]' } : {}) };
        }) : [];
        return success({
          status: result['status'], ahead_by: result['ahead_by'], behind_by: result['behind_by'],
          total_commits: result['total_commits'], base_commit: result['base_commit'],
          merge_base_commit: result['merge_base_commit'], files,
          commits: result['commits'],
        }, '比较 GitHub 分支或 Commit', true);
      } catch (error) { return failure(error, 'GitHub 比较失败'); }
    },

    github_write: async (argsJson): Promise<ToolOutcome> => {
      try {
        const args = parseArgs(argsJson);
        const repo = repositoryPath(requiredString(args, 'repository'));
        const action = requiredString(args, 'action');
        if (action === 'create_branch') {
          const branch = requiredString(args, 'branch');
          const from = optionalString(args, 'from');
          const baseRef = from ?? (await client.request<JsonRecord>('GET', '/repos/' + repo))['default_branch'];
          if (typeof baseRef !== 'string' || !baseRef) throw new Error('无法确定新分支的起始分支');
          const base = await client.request<JsonRecord>('GET', '/repos/' + repo + '/commits/' + encodeRef(baseRef));
          const sha = typeof base['sha'] === 'string' ? base['sha'] : '';
          if (!sha) throw new Error('无法确定新分支的起始 Commit SHA');
          const created = await client.request<JsonRecord>('POST', '/repos/' + repo + '/git/refs', undefined,
            { ref: 'refs/heads/' + branch, sha });
          return success({ ref: created['ref'], object: created['object'] }, '创建 GitHub 分支');
        }
        const rawPath = requiredString(args, 'path');
        const path = encodePath(rawPath);
        const message = requiredString(args, 'message');
        let branch = optionalString(args, 'branch');
        if (action === 'patch') {
          if (!branch) {
            const repository = await client.request<JsonRecord>('GET', '/repos/' + repo);
            branch = typeof repository['default_branch'] === 'string' ? repository['default_branch'] : undefined;
          }
          if (!branch) throw new Error('无法确定 patch 的目标分支');
          const result = await commitGitHubChanges(client, repo, branch, message, [{
            path: rawPath, action: 'patch', base_sha: requiredString(args, 'base_sha'),
            edits: args['edits'] as GitHubTextEdit[],
          }]);
          return success({ repository: args['repository'], branch, ...result }, '应用 GitHub 文件补丁并提交');
        }
        const endpoint = '/repos/' + repo + '/contents/' + path;
        if (action === 'create' || action === 'update') {
          const content = args['content'];
          if (typeof content !== 'string') throw new Error('content 必须是完整 UTF-8 字符串');
          const body: JsonRecord = { message, content: toBase64Utf8(content) };
          if (branch) body['branch'] = branch;
          if (action === 'update') body['sha'] = requiredString(args, 'sha');
          return success(await client.request('PUT', endpoint, undefined, body), action === 'create' ? '创建 GitHub 文件' : '更新 GitHub 文件');
        }
        if (action === 'delete') {
          const body: JsonRecord = { message, sha: requiredString(args, 'sha') };
          if (branch) body['branch'] = branch;
          return success(await client.request('DELETE', endpoint, undefined, body), '删除 GitHub 文件');
        }
        throw new Error('action 只能是 create、update、patch、delete 或 create_branch');
      } catch (error) { return failure(error, 'GitHub 写入失败'); }
    },

    github_delete_branch: async (argsJson): Promise<ToolOutcome> => {
      try {
        const args = parseArgs(argsJson);
        const repo = repositoryPath(requiredString(args, 'repository'));
        const branch = requiredString(args, 'branch');
        if (branch.startsWith('refs/') || branch.startsWith('-')) throw new Error('branch 必须是普通分支名称，不含 refs/heads/ 前缀');
        const repository = await client.request<JsonRecord>('GET', '/repos/' + repo);
        const defaultBranch = typeof repository['default_branch'] === 'string' ? repository['default_branch'] : '';
        if (!defaultBranch) throw new Error('无法读取仓库默认分支，拒绝删除');
        if (branch === defaultBranch) throw new Error('不能删除仓库默认分支：' + defaultBranch);
        await client.request('DELETE', '/repos/' + repo + '/git/refs/heads/' + encodeRef(branch));
        return success({ repository: args['repository'], branch, deleted: true }, '删除 GitHub 分支');
      } catch (error) { return failure(error, 'GitHub 分支删除失败'); }
    },

    github_commit: async (argsJson): Promise<ToolOutcome> => {
      try {
        const args = parseArgs(argsJson);
        const repo = repositoryPath(requiredString(args, 'repository'));
        const branch = requiredString(args, 'branch');
        const message = requiredString(args, 'message');
        const changes = args['changes'];
        if (!Array.isArray(changes) || changes.length === 0) throw new Error('changes 必须是非空数组');
        const normalized: GitHubChange[] = changes.map((item) => {
          if (!isRecord(item)) throw new Error('changes 每一项必须是对象');
          const path = requiredString(item, 'path'); encodePath(path);
          const action = requiredString(item, 'action');
          if (action !== 'upsert' && action !== 'patch' && action !== 'delete') throw new Error('change action 只能是 upsert、patch 或 delete');
          if (action === 'upsert' && typeof item['content'] !== 'string') throw new Error('upsert 必须提供完整 content');
          if (action === 'patch') {
            requiredString(item, 'base_sha');
            if (!Array.isArray(item['edits']) || item['edits'].length === 0) throw new Error('patch 必须提供非空 edits');
          }
          return {
            path, action,
            ...(typeof item['content'] === 'string' ? { content: item['content'] } : {}),
            ...(typeof item['base_sha'] === 'string' ? { base_sha: item['base_sha'] } : {}),
            ...(Array.isArray(item['edits']) ? { edits: item['edits'] as GitHubTextEdit[] } : {}),
          };
        });
        if (new Set(normalized.map((item) => item.path)).size !== normalized.length) throw new Error('changes 中不能重复出现同一个 path');
        const result = await commitGitHubChanges(client, repo, branch, message, normalized);
        return success({ repository: args['repository'], branch, ...result }, '批量提交并推送 GitHub 分支');
      } catch (error) { return failure(error, 'GitHub 批量提交失败'); }
    },
  };
  return { tools, executors };
}

export class GitHubToolKitProvider {
  constructor(
    private readonly kv: Pick<KvService, 'readRaw'>,
    private readonly fetcher: FetchLike = globalThis.fetch.bind(globalThis),
  ) {}

  async isConfiguredAndEnabled(): Promise<boolean> {
    if (!loadGitHubPluginConfig().enabled) return false;
    const token = await this.kv.readRaw('secrets', GITHUB_TOKEN_KEY);
    return typeof token === 'string' && token.trim().length > 0;
  }

  async getToolKitIfEnabled(): Promise<ToolKit | undefined> {
    if (!loadGitHubPluginConfig().enabled) return undefined;
    const stored = await this.kv.readRaw('secrets', GITHUB_TOKEN_KEY);
    const token = typeof stored === 'string' ? stored.trim() : '';
    if (!token) return undefined;
    return createGitHubToolKit(token, this.fetcher);
  }

  async testConnection(token: string): Promise<string> {
    const client = new GitHubRestClient(token.trim(), this.fetcher);
    const user = await client.request<JsonRecord>('GET', '/user');
    if (typeof user['login'] !== 'string') throw new Error('GitHub 返回的用户信息不完整');
    return user['login'];
  }
}
