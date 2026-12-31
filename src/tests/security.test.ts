import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { repoPath } from './helpers';
import { ADMIN_LOGIN, APP_REPO_FULL_NAME, EXPECTED_PRIVATE_REPO, PAT_PREFIX, REPO_FULL_NAME, REPO_OWNER } from '../config';

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'tests') continue;
      out.push(...listSourceFiles(full));
    } else if (/\.(ts|tsx|css|html)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

const SRC_DIR = repoPath('src');
const sourceFiles = listSourceFiles(SRC_DIR);
const indexHtml = readFileSync(repoPath('index.html'), 'utf8');

function readAllSource(): Array<{ file: string; content: string }> {
  return [
    ...sourceFiles.map((file) => ({ file: relative(repoPath(), file), content: readFileSync(file, 'utf8') })),
    { file: 'index.html', content: indexHtml },
  ];
}

describe('前端安全约束（静态检查）', () => {
  it('配置中的双仓库、管理员账号与 PAT 前缀正确', () => {
    expect(REPO_OWNER).toBe('Grubbyfans');
    expect(REPO_FULL_NAME).toBe('Grubbyfans/fronts');
    expect(APP_REPO_FULL_NAME).toBe('Grubbyfans/font-manager');
    expect(EXPECTED_PRIVATE_REPO).toBe(true);
    expect(ADMIN_LOGIN).toBe('Grubbyfans');
    expect(PAT_PREFIX).toBe('github_pat_');
  });

  it('旧授权实现、GitHub Pages 与 Cloudflare 配置已移除', () => {
    expect(existsSync(repoPath('src', 'lib', 'github', 'deviceFlow.ts'))).toBe(false);
    expect(existsSync(repoPath('relay'))).toBe(false);
    expect(existsSync(repoPath('scripts', 'postbuild.mjs'))).toBe(false);
    for (const { file, content } of readAllSource()) {
      expect(content, `${file} 不应包含 Device Flow 端点`).not.toMatch(/login\/device\/code/);
      expect(content, `${file} 不应包含中继配置`).not.toMatch(/OAUTH_RELAY|VITE_OAUTH_RELAY_URL/);
      expect(content, `${file} 不应包含 GitHub App Client ID 配置`).not.toMatch(/VITE_GITHUB_CLIENT_ID|GITHUB_CLIENT_ID/);
      expect(content, `${file} 不应包含 GitHub Pages 地址`).not.toMatch(/grubbyfans\.github\.io/);
      expect(content, `${file} 不应包含 Cloudflare`).not.toMatch(/cloudflare/i);
    }
  });

  it('仅 tokenStore 可使用 localStorage、仅 fontCache 可使用 IndexedDB，禁止其他浏览器持久化存储', () => {
    for (const { file, content } of readAllSource()) {
      expect(content, `${file} 不应调用 sessionStorage API`).not.toMatch(/\bsessionStorage\s*[.[]/);
      expect(content, `${file} 不应读写 cookie`).not.toMatch(/document\.cookie/);
      if (file !== 'src/lib/fontCache.ts') {
        expect(content, `${file} 不应调用 indexedDB API`).not.toMatch(/\bindexedDB\s*[.[]/);
      }
      if (file !== 'src/lib/github/tokenStore.ts') {
        expect(content, `${file} 不应调用 localStorage API`).not.toMatch(/\blocalStorage\s*[.[]/);
      }
    }
  });

  it('源码中不存在 eval / new Function 动态代码执行（兼容 CSP script-src self）', () => {
    for (const { file, content } of readAllSource()) {
      expect(content, `${file} 不应使用 new Function`).not.toMatch(/\bnew\s+Function\s*\(/);
      expect(content, `${file} 不应调用 eval`).not.toMatch(/(^|[^.\w])eval\s*\(/);
    }
  });

  it('源码中不存在控制台日志调用（避免令牌被日志记录）', () => {
    for (const { file, content } of readAllSource()) {
      expect(content, `${file} 不应调用 console.*`).not.toMatch(/console\.(log|info|debug|warn|error|trace)\s*\(/);
    }
  });

  it('源码中不存在硬编码凭据、Client Secret 或私钥', () => {
    const tokenPattern = /\b(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|ghu_[A-Za-z0-9]{20,}|ghs_[A-Za-z0-9]{20,})\b/;
    for (const { file, content } of readAllSource()) {
      expect(content, `${file} 不应包含 GitHub 令牌`).not.toMatch(tokenPattern);
      expect(content, `${file} 不应包含私钥`).not.toMatch(/-----BEGIN [A-Z ]*PRIVATE KEY-----/);
      expect(content, `${file} 不应包含 client_secret 赋值`).not.toMatch(/client_secret\s*[:=]/);
      expect(content, `${file} 不应请求 client_secret`).not.toMatch(/client_secret/);
    }
  });

  it('不请求未经认证的 raw.githubusercontent.com 私有资源', () => {
    for (const { file, content } of readAllSource()) {
      if (file === 'src/config.ts' || file === 'src/lib/validation.ts') continue;
      expect(content, `${file} 不应请求 raw.githubusercontent.com`).not.toMatch(/raw\.githubusercontent\.com/);
    }
    expect(indexHtml).not.toContain('raw.githubusercontent.com');
  });

  it('不引入第三方遥测或外部脚本', () => {
    for (const { file, content } of readAllSource()) {
      expect(content, `${file} 不应包含第三方遥测`).not.toMatch(
        /google-analytics|googletagmanager|sentry\.io|segment\.io|mixpanel|posthog|umami|plausible\.io/i,
      );
    }
    expect(indexHtml).not.toMatch(/<script[^>]+src=["']https?:\/\//i);
  });

  it('index.html 包含严格的 CSP，仅允许连接 GitHub API', () => {
    expect(indexHtml).toContain('http-equiv="Content-Security-Policy"');
    expect(indexHtml).toContain("default-src 'self'");
    expect(indexHtml).toContain("script-src 'self'");
    expect(indexHtml).toContain("object-src 'none'");
    expect(indexHtml).toContain("base-uri 'self'");
    expect(indexHtml).toContain("connect-src 'self' https://api.github.com;");
    expect(indexHtml).toContain("font-src 'self' data: blob:;");
    expect(indexHtml).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(indexHtml).not.toMatch(/connect-src[^;]*\*/);
  });

  it('构建产物不包含令牌、私钥、旧授权配置，并保留 CSP', () => {
    const dist = repoPath('dist');
    if (!existsSync(dist)) return;
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const full = join(dir, name);
        return statSync(full).isDirectory() ? walk(full) : [full];
      });
    for (const file of walk(dist)) {
      const content = readFileSync(file, 'latin1');
      expect(content, relative(dist, file)).not.toMatch(/\bghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/);
      expect(content, relative(dist, file)).not.toMatch(/-----BEGIN [A-Z ]*PRIVATE KEY-----/);
      expect(content, relative(dist, file)).not.toMatch(/VITE_OAUTH_RELAY_URL=|VITE_GITHUB_CLIENT_ID=/);
      expect(content, relative(dist, file)).not.toMatch(/\b0\.0\.0\.0\b/);
    }
    const builtHtml = readFileSync(join(dist, 'index.html'), 'utf8');
    expect(builtHtml).toContain('Content-Security-Policy');
    expect(builtHtml).toContain("connect-src 'self' https://api.github.com;");
  });

  it('.env.example 不包含旧授权配置，也不提供任何 PAT 注入变量', () => {
    const envExample = readFileSync(repoPath('.env.example'), 'utf8');
    expect(envExample).not.toMatch(/VITE_GITHUB_CLIENT_ID|VITE_OAUTH_RELAY_URL|PAT=/);
    expect(envExample).toMatch(/VITE_MAX_UPLOAD_MB/);
  });

  it('Vite 仅监听 127.0.0.1，base 为 /，不使用 GitHub Pages 部署', () => {
    const vite = readFileSync(repoPath('vite.config.ts'), 'utf8');
    expect(vite).toMatch(/base:\s*'\/'/);
    expect(vite).toMatch(/host:\s*'127\.0\.0\.1'/);
    expect(vite).not.toMatch(/0\.0\.0\.0/);
    expect(existsSync(repoPath('.github', 'workflows'))).toBe(false);
  });

  it('.gitignore 忽略网站依赖、构建产物与本地环境变量文件', () => {
    const gitignore = readFileSync(repoPath('.gitignore'), 'utf8');
    expect(gitignore).toContain('node_modules/');
    expect(gitignore).toContain('dist/');
    expect(gitignore).toContain('.env.local');
  });

  it('网站仓库不包含字体二进制文件与 fronts 资源数据文件', () => {
    const forbidden = ['fonts', 'licenses', 'coverage', 'manifest.json', 'manifest.schema.json'];
    for (const name of forbidden) {
      expect(existsSync(repoPath(name)), `${name} 不应出现在网站仓库`).toBe(false);
    }
  });
});
