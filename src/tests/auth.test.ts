import { describe, expect, it } from 'vitest';
import { verifyAdminAccess, AuthVerificationError } from '../lib/github/auth';
import { PAT_PREFIX } from '../config';

const PAT = `${PAT_PREFIX}test_token_1234567890`;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('Fine-grained PAT 身份与仓库写入权限校验', () => {
  function makeFetch(overrides: {
    login?: string;
    push?: boolean;
    fullName?: string;
    userStatus?: number;
    repoStatus?: number;
    userBody?: unknown;
    repoBody?: unknown;
  } = {}) {
    const calls: Array<{ url: string; auth: string | undefined }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const auth = (init?.headers as Record<string, string>).Authorization;
      calls.push({ url, auth });
      if (url.endsWith('/user')) {
        if (overrides.userStatus) {
          return jsonResponse(overrides.userBody ?? { message: 'Bad credentials' }, overrides.userStatus);
        }
        return jsonResponse(
          overrides.userBody ?? { login: overrides.login ?? 'Grubbyfans', avatar_url: 'https://avatar', name: 'Grubby' },
        );
      }
      if (url.endsWith('/repos/Grubbyfans/fronts')) {
        if (overrides.repoStatus) {
          return jsonResponse(overrides.repoBody ?? { message: 'Resource not accessible' }, overrides.repoStatus);
        }
        return jsonResponse(
          overrides.repoBody ?? {
            full_name: overrides.fullName ?? 'Grubbyfans/fronts',
            permissions: { push: overrides.push ?? true },
          },
        );
      }
      return jsonResponse({ message: 'Not Found' }, 404);
    }) as typeof fetch;
    return { fetchImpl, calls };
  }

  it('github_pat_ 前缀只做格式检查：缺失或非 Fine-grained PAT 直接拒绝且不请求 API', async () => {
    const { fetchImpl, calls } = makeFetch();
    await expect(verifyAdminAccess('', { fetchImpl })).rejects.toMatchObject({ code: 'TOKEN_INVALID' });
    await expect(verifyAdminAccess('ghp_classicToken1234567890', { fetchImpl })).rejects.toMatchObject({
      code: 'TOKEN_FORMAT',
    });
    await expect(verifyAdminAccess('github_pat_', { fetchImpl })).resolves.toBeDefined();
    expect(calls).toHaveLength(2);
  });

  it('合法 Fine-grained PAT：校验 /user 登录名与 /repos/fronts 写权限后通过', async () => {
    const { fetchImpl, calls } = makeFetch();
    const identity = await verifyAdminAccess(`  ${PAT}  `, { fetchImpl });
    expect(identity.login).toBe('Grubbyfans');
    expect(identity.tokenKind).toBe('fine-grained-pat');
    expect(identity.avatarUrl).toBe('https://avatar');
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.github.com/user',
      'https://api.github.com/repos/Grubbyfans/fronts',
    ]);
    expect(calls.every((c) => c.auth === `Bearer ${PAT}`)).toBe(true);
  });

  it('其他 GitHub 账号被拒绝，且不会继续请求仓库权限', async () => {
    const { fetchImpl, calls } = makeFetch({ login: 'other-user' });
    await expect(verifyAdminAccess(PAT, { fetchImpl })).rejects.toMatchObject({ code: 'WRONG_USER' });
    expect(calls.some((c) => c.url.includes('/repos/'))).toBe(false);
  });

  it('登录名大小写严格相等', async () => {
    const { fetchImpl } = makeFetch({ login: 'grubbyfans' });
    await expect(verifyAdminAccess(PAT, { fetchImpl })).rejects.toMatchObject({ code: 'WRONG_USER' });
  });

  it('没有 fronts 写入权限时拒绝', async () => {
    const { fetchImpl } = makeFetch({ push: false });
    await expect(verifyAdminAccess(PAT, { fetchImpl })).rejects.toMatchObject({ code: 'NO_WRITE' });
  });

  it('仓库返回 403/404 或 full_name 不匹配时拒绝', async () => {
    const forbidden = makeFetch({ repoStatus: 403 });
    await expect(verifyAdminAccess(PAT, { fetchImpl: forbidden.fetchImpl })).rejects.toMatchObject({
      code: 'NO_REPO_ACCESS',
      status: 403,
    });
    const notFound = makeFetch({ repoStatus: 404 });
    await expect(verifyAdminAccess(PAT, { fetchImpl: notFound.fetchImpl })).rejects.toMatchObject({
      code: 'NO_REPO_ACCESS',
      status: 404,
    });
    const wrongRepo = makeFetch({ fullName: 'Grubbyfans/other-repo' });
    await expect(verifyAdminAccess(PAT, { fetchImpl: wrongRepo.fetchImpl })).rejects.toMatchObject({
      code: 'NO_REPO_ACCESS',
    });
  });

  it('401、403、网络中断给出明确错误，且错误信息不包含令牌', async () => {
    const bad = makeFetch({ userStatus: 401 });
    const e401 = await verifyAdminAccess(PAT, { fetchImpl: bad.fetchImpl }).catch((e) => e);
    expect(e401).toBeInstanceOf(AuthVerificationError);
    expect(e401.code).toBe('TOKEN_INVALID');
    expect(e401.message).toContain('401');

    const forbidden = makeFetch({ userStatus: 403 });
    const e403 = await verifyAdminAccess(PAT, { fetchImpl: forbidden.fetchImpl }).catch((e) => e);
    expect(e403.code).toBe('FORBIDDEN');
    expect(e403.message).toContain('403');

    const failing = (async () => {
      throw new TypeError('network down');
    }) as typeof fetch;
    const eNet = await verifyAdminAccess(PAT, { fetchImpl: failing }).catch((e) => e);
    expect(eNet.code).toBe('NETWORK');
    expect(eNet.message).toContain('网络中断');

    for (const e of [e401, e403, eNet]) {
      expect(e.message).not.toContain(PAT);
    }
  });
});
