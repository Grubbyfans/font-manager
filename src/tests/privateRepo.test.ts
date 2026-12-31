import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tokenStore } from '../lib/github/tokenStore';
import { invalidateContentCache, PublicRepoError, readRepoFileBytes, readRepoJson } from '../lib/github/content';
import { commitChanges } from '../lib/github/gitCommit';
import { preparePlan } from '../lib/pipeline';
import { planAddFont, withChangelog, type AddFontDraft } from '../lib/ops';
import { makeSfntFont, loadRealManifest, loadRealLicensesIndex, loadRealCoverageState, loadRealSchema, readRepoBytes } from './helpers';
import { parseFont } from '../lib/fontParser';

const PAT = 'github_pat_test_private_repo_access';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

beforeEach(() => {
  tokenStore.set(PAT);
  invalidateContentCache();
});

afterEach(() => {
  tokenStore.clear();
  invalidateContentCache();
  vi.restoreAllMocks();
});

describe('私有仓库读取与可见性安全检查', () => {
  it('所有读取都携带 Bearer 授权并走 Git Blobs API，不请求公开 Raw 地址', async () => {
    const calls: Array<{ url: string; auth?: string; accept?: string }> = [];
    const bytes = readRepoBytes('manifest.json');
    const sha = 'blob-manifest';
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        auth: (init?.headers as Record<string, string> | undefined)?.Authorization,
        accept: (init?.headers as Record<string, string> | undefined)?.Accept,
      });
      if (url.endsWith('/git/ref/heads/main')) return jsonResponse({ object: { sha: 'h1' } });
      if (url.includes('/git/commits/h1')) return jsonResponse({ sha: 'h1', tree: { sha: 't1' } });
      if (url.includes('/git/trees/t1?recursive=1')) {
        return jsonResponse({ sha: 't1', truncated: false, tree: [{ path: 'manifest.json', mode: '100644', type: 'blob', sha, size: bytes.length }] });
      }
      if (url.endsWith(`/git/blobs/${sha}`)) return new Response(bytes as unknown as BodyInit, { status: 200 });
      return jsonResponse({ message: 'Not Found' }, 404);
    }) as typeof fetch;

    const data = await readRepoJson<{ catalogVersion: number }>('manifest.json', { fetchImpl });
    expect(data.catalogVersion).toBe(3);
    expect(calls.every((c) => c.auth === `Bearer ${PAT}`)).toBe(true);
    expect(calls.some((c) => c.url.startsWith('https://api.github.com'))).toBe(true);
    expect(calls.some((c) => c.url.includes('raw.githubusercontent.com'))).toBe(false);
    expect(calls.some((c) => c.accept?.includes('application/vnd.github.raw+json'))).toBe(true);
  });

  it('并发读取多个文件时复用同一次 HEAD / Tree 请求', async () => {
    const manifestBytes = readRepoBytes('manifest.json');
    const licenseBytes = new TextEncoder().encode('license');
    let refCalls = 0;
    let treeCalls = 0;
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/git/ref/heads/main')) {
        refCalls += 1;
        return jsonResponse({ object: { sha: 'h1' } });
      }
      if (url.includes('/git/commits/h1')) return jsonResponse({ sha: 'h1', tree: { sha: 't1' } });
      if (url.includes('/git/trees/t1?recursive=1')) {
        treeCalls += 1;
        return jsonResponse({
          sha: 't1',
          truncated: false,
          tree: [
            { path: 'manifest.json', mode: '100644', type: 'blob', sha: 'm1', size: manifestBytes.length },
            { path: 'licenses/LICENSE.txt', mode: '100644', type: 'blob', sha: 'l1', size: licenseBytes.length },
          ],
        });
      }
      if (url.endsWith('/git/blobs/m1')) return new Response(manifestBytes as unknown as BodyInit, { status: 200 });
      if (url.endsWith('/git/blobs/l1')) return new Response(licenseBytes as unknown as BodyInit, { status: 200 });
      return jsonResponse({ message: 'Not Found' }, 404);
    }) as typeof fetch;

    const [manifest, license] = await Promise.all([
      readRepoJson<{ catalogVersion: number }>('manifest.json', { fetchImpl }),
      readRepoFileBytes('licenses/LICENSE.txt', { fetchImpl }),
    ]);
    expect(manifest.catalogVersion).toBe(3);
    expect(license).toEqual(licenseBytes);
    expect(refCalls).toBe(1);
    expect(treeCalls).toBe(1);
  });

  it('34 MiB 大字体文件通过 raw media type 直接返回原始字节，无多余 Base64 副本', async () => {
    const big = new Uint8Array(34 * 1024 * 1024);
    for (let i = 0; i < big.length; i += 4096) big[i] = i & 0xff;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/git/ref/heads/main')) return jsonResponse({ object: { sha: 'h1' } });
      if (url.includes('/git/commits/h1')) return jsonResponse({ sha: 'h1', tree: { sha: 't1' } });
      if (url.includes('/git/trees/t1?recursive=1')) {
        return jsonResponse({ sha: 't1', truncated: false, tree: [{ path: 'fonts/chinese/big/Big.ttf', mode: '100644', type: 'blob', sha: 'big-sha', size: big.length }] });
      }
      if (url.endsWith('/git/blobs/big-sha')) {
        expect((init?.headers as Record<string, string>).Accept).toContain('raw');
        return new Response(big as unknown as BodyInit, { status: 200 });
      }
      return jsonResponse({ message: 'Not Found' }, 404);
    }) as typeof fetch;

    const result = await readRepoFileBytes('fonts/chinese/big/Big.ttf', { fetchImpl });
    expect(result.length).toBe(big.length);
    expect(result[0]).toBe(big[0]);
    expect(result[big.length - 4096]).toBe(big[big.length - 4096]);
  });

  it('兼容服务端返回 base64 JSON 的情况（仅解码一次）', async () => {
    const bytes = new Uint8Array([0, 10, 13, 255, 65, 66]);
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/git/ref/heads/main')) return jsonResponse({ object: { sha: 'h1' } });
      if (url.includes('/git/commits/h1')) return jsonResponse({ sha: 'h1', tree: { sha: 't1' } });
      if (url.includes('/git/trees/t1?recursive=1')) {
        return jsonResponse({ sha: 't1', truncated: false, tree: [{ path: 'fonts/english/a/A.ttf', mode: '100644', type: 'blob', sha: 's1', size: bytes.length }] });
      }
      if (url.endsWith('/git/blobs/s1')) return jsonResponse({ encoding: 'base64', content: Buffer.from(bytes).toString('base64') });
      return jsonResponse({ message: 'Not Found' }, 404);
    }) as typeof fetch;
    expect(await readRepoFileBytes('fonts/english/a/A.ttf', { fetchImpl })).toEqual(bytes);
  });

  it('仓库为 Public 时抛出 PublicRepoError：阻止写入，也不生成提交计划', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === 'https://api.github.com/repos/Grubbyfans/fronts') {
        return jsonResponse({ full_name: 'Grubbyfans/fronts', private: false, default_branch: 'main', permissions: { push: true } });
      }
      return jsonResponse({ message: 'Not Found' }, 404);
    }) as typeof fetch;

    await expect(
      commitChanges(
        { message: 'x', changes: [{ path: 'manifest.json', kind: 'upsert', bytes: new TextEncoder().encode('{}') }] },
        { fetchImpl },
      ),
    ).rejects.toBeInstanceOf(PublicRepoError);
    expect(calls).toEqual(['https://api.github.com/repos/Grubbyfans/fronts']);

    const draft: AddFontDraft = {
      id: 'public-block', family: 'Public Block', displayName: 'Public Block', category: 'english',
      description: '公开仓库写入拦截测试', author: 'Tester',
      sourceUrl: 'https://example.com', originalDownloadUrl: 'https://example.com',
      preview: { latin: 'Hello' },
      license: { name: 'OFL-1.1', evidence: '测试用途，明确允许再分发。', text: 'SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007\n' },
      variants: [{ filename: 'PB.ttf', bytes: makeSfntFont(), parsed: parseFont(makeSfntFont().buffer.slice(0) as ArrayBuffer) }],
    };
    const plan = withChangelog(await planAddFont({
      manifest: loadRealManifest(), licensesIndex: loadRealLicensesIndex(), coverage: loadRealCoverageState(),
    }, draft));
    await expect(preparePlan(plan, { schema: loadRealSchema(), fetchImpl })).rejects.toBeInstanceOf(PublicRepoError);
    expect(calls.every((u) => u === 'https://api.github.com/repos/Grubbyfans/fronts')).toBe(true);
  });
});
