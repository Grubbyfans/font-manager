import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fixtureFiles,
  loadRealCoverageState,
  loadRealLicensesIndex,
  loadRealManifest,
  loadRealSchema,
  readRepoBytes,
  readRepoText,
} from './helpers';
import { tokenStore } from '../lib/github/tokenStore';
import { AuthExpiredError, ConflictError, GitHubApiError, PermissionDeniedError, getHeadSha, githubRequest } from '../lib/github/api';
import { invalidateContentCache } from '../lib/github/content';
import { commitChanges } from '../lib/github/gitCommit';
import { executePlan, ValidationFailedError } from '../lib/pipeline';
import { planAddFont, withChangelog, type AddFontDraft } from '../lib/ops';
import { parseFont } from '../lib/fontParser';
import { PathSafetyError } from '../lib/repo';
import type { LicensesIndex, Manifest } from '../types';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

beforeEach(() => {
  tokenStore.set('test-token');
  invalidateContentCache();
});

afterEach(() => {
  tokenStore.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('会话令牌存储', () => {
  it('保存在内存中，不设本地自动过期，仅在 clear 时清除', () => {
    tokenStore.clear();
    tokenStore.set('github_pat_memory_test');
    expect(tokenStore.get()).toBe('github_pat_memory_test');
    expect(tokenStore.getIdentity()).toBeNull();
    tokenStore.clear();
    expect(tokenStore.get()).toBeNull();
  });

  it('持久化到 localStorage，刷新或重启浏览器（重新加载模块）后可恢复，clear 时清除', async () => {
    const data = new Map<string, string>();
    const mockStorage = {
      get length() {
        return data.size;
      },
      clear: () => data.clear(),
      getItem: (key: string) => data.get(key) ?? null,
      key: (index: number) => Array.from(data.keys())[index] ?? null,
      removeItem: (key: string) => void data.delete(key),
      setItem: (key: string, value: string) => void data.set(key, value),
    } as Storage;
    const g = globalThis as Record<string, unknown>;
    const originalLocal = g.localStorage;
    g.localStorage = mockStorage;
    try {
      tokenStore.clear();
      const identity = {
        login: 'Grubbyfans',
        avatarUrl: '',
        name: null,
        tokenKind: 'fine-grained-pat' as const,
        repoPrivate: true,
        verifiedAt: Date.now(),
      };
      tokenStore.set('github_pat_session_test', identity);
      expect(data.size).toBe(1);
      expect([...data.values()][0]).toContain('github_pat_session_test');

      // 模拟刷新页面或重启浏览器：重新加载模块后从 localStorage 恢复
      vi.resetModules();
      const { tokenStore: reloaded } = await import('../lib/github/tokenStore');
      expect(reloaded.get()).toBe('github_pat_session_test');
      expect(reloaded.getIdentity()?.login).toBe('Grubbyfans');
      expect(reloaded.restore()?.token).toBe('github_pat_session_test');
      expect(reloaded.restore()?.identity.login).toBe('Grubbyfans');

      reloaded.clear();
      expect(data.size).toBe(0);
      expect(reloaded.get()).toBeNull();
    } finally {
      tokenStore.clear();
      g.localStorage = originalLocal;
    }
  });

  it('不读写 sessionStorage / cookie，localStorage 不可用时退化为仅内存会话', () => {
    const trap = new Proxy(
      {},
      {
        get() {
          throw new Error('禁止访问浏览器存储');
        },
      },
    );
    const g = globalThis as Record<string, unknown>;
    const originalSession = g.sessionStorage;
    const originalLocal = g.localStorage;
    g.sessionStorage = trap;
    g.localStorage = trap;
    try {
      tokenStore.set('github_pat_memory_test2');
      expect(tokenStore.get()).toBe('github_pat_memory_test2');
      tokenStore.clear();
    } finally {
      g.sessionStorage = originalSession;
      g.localStorage = originalLocal;
    }
  });
});

class FakeGitHub {
  headSha = 'h1';
  treeSha = 't1';
  files: Map<string, number>;
  truncated = false;
  refReads = 0;
  /** 第 N 次（从 1 开始）读取 ref 之后返回的新 HEAD，用于模拟并发提交 */
  switchHeadAfterRead: number | null = null;
  switchedHead = 'h2';
  patchStatus = 200;
  calls: string[] = [];
  blobs = new Map<string, string>();
  createdTree: { base_tree?: string; tree: Array<{ path: string; mode: string; type: string; sha: string | null }> } | null = null;
  createdCommit: { message: string; tree: string; parents: string[] } | null = null;
  patchBody: { sha: string; force: boolean } | null = null;
  private blobSeq = 0;
  private = true;
  contents = new Map<string, Uint8Array>(fixtureFiles());

  constructor(files: Map<string, number>) {
    this.files = new Map(files);
  }

  fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const path = url.replace('https://api.github.com', '');
    this.calls.push(`${method} ${path}`);
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    if (auth !== 'Bearer test-token') return jsonResponse({ message: 'Bad credentials' }, 401);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;

    if (method === 'GET' && path === '/repos/Grubbyfans/fronts') {
      return jsonResponse({
        full_name: 'Grubbyfans/fronts',
        private: this.private,
        default_branch: 'main',
        permissions: { push: true, pull: true },
      });
    }
    if (method === 'GET' && /\/git\/blobs\/[^/?]+$/.test(path)) {
      const sha = path.split('/').pop()!;
      const accept = String((init?.headers as Record<string, string> | undefined)?.Accept ?? '');
      if (sha.startsWith('blob-')) {
        const bytes = this.contents.get(decodeURIComponent(sha.slice(5)));
        if (!bytes) return jsonResponse({ message: 'Not Found' }, 404);
        if (accept.includes('raw')) return new Response(bytes as unknown as BodyInit, { status: 200 });
        return jsonResponse({ encoding: 'base64', content: Buffer.from(bytes).toString('base64') });
      }
      const encoded = this.blobs.get(sha);
      if (encoded === undefined) return jsonResponse({ message: 'Not Found' }, 404);
      if (accept.includes('raw')) return new Response(Buffer.from(encoded, 'base64') as unknown as BodyInit, { status: 200 });
      return jsonResponse({ encoding: 'base64', content: encoded });
    }
    if (method === 'GET' && /\/git\/ref\/heads\/main$/.test(path)) {
      this.refReads += 1;
      if (this.switchHeadAfterRead !== null && this.refReads > this.switchHeadAfterRead) {
        return jsonResponse({ ref: 'refs/heads/main', object: { sha: this.switchedHead, type: 'commit' } });
      }
      return jsonResponse({ ref: 'refs/heads/main', object: { sha: this.headSha, type: 'commit' } });
    }
    if (method === 'GET' && /\/git\/commits\/[^/?]+$/.test(path)) {
      return jsonResponse({ sha: this.headSha, tree: { sha: this.treeSha }, parents: [], message: 'base' });
    }
    if (method === 'GET' && /\/git\/trees\/[^/?]+\?recursive=1$/.test(path)) {
      return jsonResponse({
        sha: this.treeSha,
        truncated: this.truncated,
        tree: [...this.files.entries()].map(([p, size]) => ({ path: p, mode: '100644', type: 'blob', sha: `blob-${encodeURIComponent(p)}`, size })),
      });
    }
    if (method === 'POST' && path.endsWith('/git/blobs')) {
      expect(body.encoding).toBe('base64');
      this.blobSeq += 1;
      const sha = `new-blob-${this.blobSeq}`;
      this.blobs.set(sha, body.content);
      return jsonResponse({ sha }, 201);
    }
    if (method === 'POST' && path.endsWith('/git/trees')) {
      this.createdTree = body;
      return jsonResponse({ sha: 't2' }, 201);
    }
    if (method === 'POST' && path.endsWith('/git/commits')) {
      this.createdCommit = body;
      return jsonResponse({ sha: 'c2', tree: { sha: body.tree }, parents: [{ sha: body.parents[0] }], message: body.message }, 201);
    }
    if (method === 'PATCH' && path.endsWith('/git/refs/heads/main')) {
      this.patchBody = body;
      if (this.patchStatus !== 200) return jsonResponse({ message: 'Update is not a fast forward' }, this.patchStatus);
      this.headSha = body.sha;
      return jsonResponse({ ref: 'refs/heads/main', object: { sha: body.sha, type: 'commit' } });
    }
    return jsonResponse({ message: `unhandled ${method} ${path}` }, 404);
  }) as typeof fetch;
}

describe('Git Database API 原子提交', () => {
  const baseFiles = () =>
    new Map<string, number>([
      ['README.md', 10],
      ['manifest.json', 100],
      ['fonts/english/literata/Literata-Regular.ttf', 50],
    ]);
  const bytes = new Uint8Array([0, 1, 2, 253, 254, 255, 10, 13, 65]);

  it('按顺序创建 Blob / Tree / Commit 并更新引用，删除项使用 sha=null，force=false', async () => {
    const gh = new FakeGitHub(baseFiles());
    const result = await commitChanges(
      {
        message: 'feat(catalog): 测试提交',
        expectedHead: 'h1',
        changes: [
          { path: 'fonts/chinese/demo/Demo.ttf', kind: 'upsert', bytes },
          { path: 'manifest.json', kind: 'upsert', bytes: new TextEncoder().encode('{}') },
          { path: 'fonts/english/literata/Literata-Regular.ttf', kind: 'delete' },
        ],
      },
      { fetchImpl: gh.fetch },
    );

    expect(result).toMatchObject({
      commitSha: 'c2',
      treeSha: 't2',
      parentSha: 'h1',
      filesChanged: 3,
      filesAdded: 1,
      filesUpdated: 1,
      filesDeleted: 1,
    });
    expect(result.htmlUrl).toContain('/commit/c2');

    // 所有相关文件都在同一个 Commit 中：只有一次 commit、一次 ref 更新
    const commitCalls = gh.calls.filter((c) => c.startsWith('POST ') && c.endsWith('/git/commits'));
    const patchCalls = gh.calls.filter((c) => c.startsWith('PATCH '));
    expect(commitCalls).toHaveLength(1);
    expect(patchCalls).toHaveLength(1);

    expect(Buffer.from(gh.blobs.get('new-blob-1')!, 'base64').equals(Buffer.from(bytes))).toBe(true);
    expect(gh.createdCommit).toEqual({ message: 'feat(catalog): 测试提交', tree: 't2', parents: ['h1'] });
    expect(gh.patchBody).toEqual({ sha: 'c2', force: false });
    expect(gh.createdTree?.base_tree).toBe('t1');
    expect(gh.createdTree?.tree).toEqual([
      { path: 'fonts/chinese/demo/Demo.ttf', mode: '100644', type: 'blob', sha: 'new-blob-1' },
      { path: 'manifest.json', mode: '100644', type: 'blob', sha: 'new-blob-2' },
      { path: 'fonts/english/literata/Literata-Regular.ttf', mode: '100644', type: 'blob', sha: null },
    ]);

    // 提交前必须再次读取 ref 检查 HEAD 是否变化
    expect(gh.refReads).toBe(2);
  });

  it('expectedHead 与远端不一致时立即中止，不创建任何 Blob / Commit', async () => {
    const gh = new FakeGitHub(baseFiles());
    gh.headSha = 'h-new';
    await expect(
      commitChanges(
        { message: 'x', expectedHead: 'h-old', changes: [{ path: 'manifest.json', kind: 'upsert', bytes }] },
        { fetchImpl: gh.fetch },
      ),
    ).rejects.toMatchObject({ code: 'HEAD_CHANGED' });
    expect(gh.calls.some((c) => c.startsWith('POST ') || c.startsWith('PATCH '))).toBe(false);
  });

  it('创建 Tree 之后 HEAD 被他人更新时中止提交，不覆盖他人提交', async () => {
    const gh = new FakeGitHub(baseFiles());
    gh.switchHeadAfterRead = 1;
    await expect(
      commitChanges(
        { message: 'x', changes: [{ path: 'manifest.json', kind: 'upsert', bytes }] },
        { fetchImpl: gh.fetch },
      ),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(gh.createdCommit).toBeNull();
    expect(gh.patchBody).toBeNull();
  });

  it('更新引用返回 422 时转换为并发冲突错误（不强制覆盖）', async () => {
    const gh = new FakeGitHub(baseFiles());
    gh.patchStatus = 422;
    await expect(
      commitChanges(
        { message: 'x', changes: [{ path: 'manifest.json', kind: 'upsert', bytes }] },
        { fetchImpl: gh.fetch },
      ),
    ).rejects.toMatchObject({ code: 'REF_UPDATE_FAILED' });
    expect(gh.patchBody?.force).toBe(false);
  });

  it('删除不存在的文件时在创建 Blob 之前中止', async () => {
    const gh = new FakeGitHub(baseFiles());
    await expect(
      commitChanges(
        { message: 'x', changes: [{ path: 'fonts/chinese/ghost/Ghost.ttf', kind: 'delete' }] },
        { fetchImpl: gh.fetch },
      ),
    ).rejects.toMatchObject({ code: 'DELETE_MISSING' });
    expect(gh.calls.some((c) => c.startsWith('POST '))).toBe(false);
  });

  it('受保护路径在发出任何网络请求前被拒绝', async () => {
    const gh = new FakeGitHub(baseFiles());
    await expect(
      commitChanges(
        { message: 'x', changes: [{ path: 'README.md', kind: 'delete' }] },
        { fetchImpl: gh.fetch },
      ),
    ).rejects.toBeInstanceOf(PathSafetyError);
    expect(gh.calls).toHaveLength(0);
  });

  it('令牌缺失或收到 401 时抛出 AuthExpiredError 并清空内存令牌', async () => {
    const gh = new FakeGitHub(baseFiles());
    tokenStore.clear();
    await expect(
      commitChanges({ message: 'x', changes: [{ path: 'manifest.json', kind: 'upsert', bytes }] }, { fetchImpl: gh.fetch }),
    ).rejects.toBeInstanceOf(AuthExpiredError);

    tokenStore.set('wrong-token');
    await expect(getHeadSha(undefined, { fetchImpl: gh.fetch })).rejects.toBeInstanceOf(AuthExpiredError);
    expect(tokenStore.get()).toBeNull();
  });

  it('仓库文件树被截断时拒绝提交', async () => {
    const gh = new FakeGitHub(baseFiles());
    gh.truncated = true;
    await expect(
      commitChanges({ message: 'x', changes: [{ path: 'manifest.json', kind: 'upsert', bytes }] }, { fetchImpl: gh.fetch }),
    ).rejects.toThrow(/截断/);
  });
});

describe('提交前校验 + 提交 端到端（模拟 GitHub API 与 Raw）', () => {
  function buildBaseFiles(_manifest: Manifest, _index: LicensesIndex): Map<string, number> {
    const files = new Map<string, number>();
    for (const [path, bytes] of fixtureFiles()) files.set(path, bytes.length);
    return files;
  }

  function draft(): AddFontDraft {
    const text = 'SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007\n\nCopyright 2026 Pipeline Test.\n';
    const realBytes = readRepoBytes('fonts/english/literata/Literata-Regular.ttf');
    const fontBytes = new Uint8Array([...realBytes, 7, 7, 7, 7]);
    const parsed = parseFont(fontBytes.buffer.slice(fontBytes.byteOffset, fontBytes.byteOffset + fontBytes.byteLength) as ArrayBuffer);
    return {
      id: 'pipeline-demo',
      family: 'Pipeline Demo',
      displayName: '流水线演示字体',
      category: 'english',
      description: '端到端测试字体',
      author: 'Pipeline Author',
      sourceUrl: 'https://example.com/pipeline',
      originalDownloadUrl: 'https://example.com/pipeline/release',
      preview: { latin: 'Hello Pipeline', chinese: undefined },
      license: { name: 'OFL-1.1', evidence: '官方 OFL 原文，明确允许再分发。', text },
      sourceVerification: {
        officialSource: 'https://example.com/pipeline',
        documents: [{ url: 'https://example.com/pipeline/OFL.txt', sha256: 'c'.repeat(64) }],
        review: '已核对官方仓库 OFL 原文与上传许可证一致。',
      },
      variants: [
        {
          filename: 'PipelineDemo-Regular.ttf',
          // 使用合成字体文件（追加 4 个字节使 SHA-256 与仓库已有文件不同），确保提交前校验会真实解析字体
          bytes: fontBytes,
          parsed,
        },
      ],
      redistributableConfirmed: true,
    };
  }

  async function makePlan() {
    const manifest = loadRealManifest();
    const licensesIndex = loadRealLicensesIndex();
    const ctx = {
      manifest,
      licensesIndex,
      coverage: loadRealCoverageState(),
      now: new Date('2026-12-30T05:00:00Z'),
      readText: (p: string) => (p === 'CHANGELOG.md' ? readRepoText('CHANGELOG.md') : undefined),
    };
    const plan = withChangelog(await planAddFont(ctx, draft()));
    const gh = new FakeGitHub(buildBaseFiles(manifest, licensesIndex));
    const schema = loadRealSchema();
    return { plan, gh, schema, manifest, licensesIndex };
  }

  it('校验通过后以单个 Commit 提交字体、许可证、manifest、licenses.json 与 CHANGELOG', async () => {
    const { plan, gh, schema } = await makePlan();
    const result = await executePlan(plan, { deps: { schema, fetchImpl: gh.fetch } });
    expect(result.validation.ok).toBe(true);
    expect(result.commit.commitSha).toBe('c2');
    expect(gh.createdCommit?.message).toContain('新增字体');
    expect(gh.createdCommit?.message).toContain(`[catalog v${loadRealManifest().catalogVersion + 1}]`);
    expect(gh.patchBody).toEqual({ sha: 'c2', force: false });
    // 一次提交包含：字体文件 + 新许可证 + manifest + licenses.json + CHANGELOG
    expect(gh.createdTree?.tree.map((e) => e.path).sort()).toEqual(
      [
        'CHANGELOG.md',
        'coverage/sources.json',
        'coverage/verification.json',
        'fonts/english/pipeline-demo/PipelineDemo-Regular.ttf',
        'licenses/OFL/pipeline-demo-OFL.txt',
        'licenses/licenses.json',
        'manifest.json',
      ].sort(),
    );
    expect(gh.calls.filter((c) => c.startsWith('POST ') && c.endsWith('/git/commits'))).toHaveLength(1);
  });

  it('校验失败时不创建任何 Blob / Commit（不会产生不完整字体记录）', async () => {
    const { plan, gh, schema } = await makePlan();
    // 破坏预览文字：字体文件不覆盖中文样例
    const broken = {
      ...plan,
      manifest: JSON.parse(JSON.stringify(plan.manifest)) as Manifest,
    };
    const font = broken.manifest.fonts.at(-1)!;
    font.preview.chinese = '静';

    await expect(executePlan(broken, { deps: { schema, fetchImpl: gh.fetch } })).rejects.toBeInstanceOf(ValidationFailedError);
    expect(gh.calls.some((c) => c.startsWith('POST ') || c.startsWith('PATCH '))).toBe(false);
  });

  it('校验与提交之间远端 HEAD 变化时中止提交，不覆盖他人提交', async () => {
    const { plan, gh, schema } = await makePlan();
    gh.switchHeadAfterRead = 1; // 第一次读（preparePlan）得到 h1，之后变成 h2

    await expect(executePlan(plan, { deps: { schema, fetchImpl: gh.fetch } })).rejects.toBeInstanceOf(ConflictError);
    expect(gh.createdCommit).toBeNull();
    expect(gh.patchBody).toBeNull();
  });
});

// 保留 GitHubApiError 引用，确保错误类型在测试中被加载
void GitHubApiError;


describe('GitHub API 错误提示（401 / 403 / 网络中断）', () => {
  it('401 清空内存令牌并提示重新输入 PAT', async () => {
    tokenStore.set('github_pat_memory_test');
    const fetchImpl = (async () => jsonResponse({ message: 'Bad credentials' }, 401)) as typeof fetch;
    const err = (await githubRequest('/user', {}, { fetchImpl }).catch((e) => e)) as GitHubApiError;
    expect(err).toBeInstanceOf(AuthExpiredError);
    expect(err.message).toContain('401');
    expect(tokenStore.get()).toBeNull();
  });

  it('403（非速率限制）抛出 PermissionDeniedError，提示缺少 Contents 写权限且不清空令牌', async () => {
    tokenStore.set('github_pat_memory_test');
    const fetchImpl = (async () =>
      jsonResponse({ message: 'Resource not accessible by personal access token' }, 403, {
        'x-ratelimit-remaining': '4999',
      })) as typeof fetch;
    const err = (await githubRequest('/repos/Grubbyfans/fronts/git/refs/heads/main', {}, { fetchImpl }).catch((e) => e)) as GitHubApiError;
    expect(err).toBeInstanceOf(PermissionDeniedError);
    expect(err.message).toContain('403');
    expect(err.message).toContain('Contents: Read and write');
    expect(tokenStore.get()).toBe('github_pat_memory_test');
  });

  it('网络中断给出明确错误', async () => {
    tokenStore.set('github_pat_memory_test');
    const fetchImpl = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    const err = (await githubRequest('/user', {}, { fetchImpl }).catch((e) => e)) as GitHubApiError;
    expect(err).toBeInstanceOf(GitHubApiError);
    expect(err.code).toBe('network');
    expect(err.message).toContain('网络中断');
  });

  it('GitHub API 请求禁用浏览器 HTTP 缓存（避免提交后读到旧 HEAD / 旧 manifest）', async () => {
    tokenStore.set('github_pat_memory_test');
    const seen: RequestInit[] = [];
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(init ?? {});
      return jsonResponse({ object: { sha: 'abc' } });
    }) as typeof fetch;
    await githubRequest('/repos/Grubbyfans/fronts/git/ref/heads/main', {}, { fetchImpl });
    expect(seen).toHaveLength(1);
    expect(seen[0].cache).toBe('no-store');
  });
});
