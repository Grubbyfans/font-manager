import { REPO_FULL_NAME } from '../config';
import type {
  CoverageSources,
  CoverageVerification,
  LicensesIndex,
  Manifest,
  ReadingProfile,
} from '../types';
import { parseFont, type ParsedFont } from './fontParser';
import { withChangelog, type OperationPlan } from './ops';
import { VirtualRepo, type FileChange } from './repo';
import { sha256Hex } from './sha256';
import { validateCatalog, type LicenseFileInfo, type ValidationIssue, type ValidationResult } from './validation';
import {
  ConflictError,
  getCommit,
  getHeadSha,
  getTreeFiles,
  githubRequest,
  type RequestDeps,
} from './github/api';
import { commitChanges, type CommitProgress, type CommitResult } from './github/gitCommit';
import { assertPrivateRepo, readRepoFileBytes, readRepoFileText, readRepoJson } from './github/content';
import { loadSchema } from './manifest';

export class ValidationFailedError extends Error {
  readonly errors: ValidationIssue[];
  constructor(errors: ValidationIssue[]) {
    super(`提交前校验未通过（${errors.length} 个错误）`);
    this.name = 'ValidationFailedError';
    this.errors = errors;
  }
}

export interface PipelineDeps {
  schema?: Record<string, unknown>;
  fetchImpl?: typeof fetch;
  requestDeps?: RequestDeps;
}

const READING_PROFILE_PATH = 'coverage/reading-v1.json';
const COVERAGE_SOURCES_PATH = 'coverage/sources.json';
const COVERAGE_VERIFICATION_PATH = 'coverage/verification.json';

/**
 * 对 fronts 仓库的 manifest.schema.json 做向后兼容的本地超集扩展：
 * 保留既有 OFL/IPA 条目的全部约束与数据结构，仅放开个人私有字体仓库所需的
 * 自定义许可证名称、redistributable=false 与 licenses/CUSTOM/ 目录。
 * 不修改 fronts 仓库中的原始 schema 文件；待仓库私有化后可按需同步扩展。
 */
export function extendSchemaForPrivateLicenses(schema: Record<string, unknown>): Record<string, unknown> {
  const defs = schema.$defs as Record<string, { properties?: Record<string, Record<string, unknown>> }> | undefined;
  if (!defs?.license?.properties) return schema;
  const next = JSON.parse(JSON.stringify(schema)) as typeof schema;
  const nextDefs = next.$defs as Record<string, { properties?: Record<string, Record<string, unknown>> }>;
  const props = nextDefs.license.properties!;
  props.name = { type: 'string', minLength: 1 };
  props.redistributable = { type: 'boolean' };
  if (props.file) {
    props.file.pattern = '^licenses/(OFL|IPA|CUSTOM)/[a-z0-9-]+-(OFL\\.txt|IPA\\.md|LICENSE\\.txt)$';
  }
  // 字体条目新增可选 disabled 字段：管理后台禁用后，手机端不展示该字体。
  if (nextDefs.font?.properties) {
    nextDefs.font.properties.disabled = { type: 'boolean', description: '为 true 时手机端不展示该字体。' };
  }
  return next;
}

async function fetchRepoJson<T>(path: string, deps: RequestDeps): Promise<T | null> {
  try {
    return await readRepoJson<T>(path, deps);
  } catch {
    return null;
  }
}

/** 优先读取本次变更中的覆盖文件内容，否则通过带授权的 GitHub API 读取当前仓库文件。 */
async function readCoverageJson<T>(
  path: string,
  virtual: VirtualRepo,
  deps: RequestDeps,
): Promise<T | null> {
  const local = virtual.text(path);
  if (local !== undefined) {
    try {
      return JSON.parse(local) as T;
    } catch {
      return null;
    }
  }
  return fetchRepoJson<T>(path, deps);
}

export interface PreparedPlan {
  plan: OperationPlan;
  baseHead: string;
  baseFiles: Map<string, number>;
  changes: FileChange[];
  validation: ValidationResult;
}

export async function readBaseTree(deps: RequestDeps = {}): Promise<{ headSha: string; files: Map<string, number> }> {
  const headSha = await getHeadSha(undefined, deps);
  const commit = await getCommit(headSha, deps);
  const tree = await getTreeFiles(commit.tree.sha, deps);
  return { headSha, files: tree.files };
}

/** 拉取并校验当前仓库（只读），可选深度校验（下载全部字体文件）。 */
export async function validateCurrentRepo(opts: {
  manifest: Manifest;
  licensesIndex: LicensesIndex;
  schema: Record<string, unknown>;
  baseFiles: Map<string, number>;
  deep?: boolean;
  deps?: RequestDeps;
  onProgress?: (done: number, total: number, label: string) => void;
}): Promise<ValidationResult> {
  const deps: RequestDeps = { ...(opts.deps ?? {}) };
  const files = new VirtualRepo(opts.baseFiles, []);

  const licenseFiles = new Map<string, LicenseFileInfo>();
  const licensePaths = [...new Set(opts.manifest.fonts.map((f) => f.license?.file).filter(Boolean))];
  await Promise.all(
    licensePaths.map(async (path) => {
      try {
        const bytes = await readRepoFileBytes(path, deps);
        licenseFiles.set(path, { text: new TextDecoder().decode(bytes), sha256: await sha256Hex(bytes) });
      } catch {
        /* 缺失的许可证文件会在校验中以“文件不存在”报出 */
      }
    }),
  );

  const parsedFonts = new Map<string, ParsedFont>();
  const actualHashes = new Map<string, string>();
  const extraErrors: ValidationIssue[] = [];

  const [readingProfile, verification, sources] = await Promise.all([
    fetchRepoJson<ReadingProfile>(READING_PROFILE_PATH, deps),
    fetchRepoJson<CoverageVerification>(COVERAGE_VERIFICATION_PATH, deps),
    fetchRepoJson<CoverageSources>(COVERAGE_SOURCES_PATH, deps),
  ]);
  if (!readingProfile) {
    extraErrors.push({
      level: 'error',
      code: 'coverage-profile',
      message: `无法读取字符覆盖基准文件：${READING_PROFILE_PATH}`,
      path: READING_PROFILE_PATH,
    });
  }

  if (opts.deep) {
    const targets = opts.manifest.fonts.flatMap((f) => (f.variants ?? []).map((v) => v.file));
    let done = 0;
    for (const path of targets) {
      opts.onProgress?.(done, targets.length, path);
      try {
        const bytes = await readRepoFileBytes(path, deps);
        actualHashes.set(path, await sha256Hex(bytes));
        try {
          parsedFonts.set(path, parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer));
        } catch (e) {
          extraErrors.push({ level: 'error', code: 'font-parse', message: `字体文件无法解析：${path}：${(e as Error).message}`, path });
        }
      } catch {
        /* 下载失败由大小/存在性校验间接体现；这里忽略，避免中断整轮校验 */
      }
      done += 1;
      opts.onProgress?.(done, targets.length, path);
    }
  }

  const result = await validateCatalog({
    manifest: opts.manifest,
    licensesIndex: opts.licensesIndex,
    schema: extendSchemaForPrivateLicenses(opts.schema),
    files,
    parsedFonts: opts.deep ? parsedFonts : undefined,
    licenseFiles,
    actualHashes: opts.deep ? actualHashes : undefined,
    readingProfile,
    verification,
    sources,
  });

  if (extraErrors.length) {
    result.errors.push(...extraErrors);
    result.ok = false;
    const metaCheck = result.checks.find((c) => c.id === 'coverageMeta');
    if (metaCheck && metaCheck.status === 'pass') {
      const coverageCodes = new Set(['coverage-profile', 'coverage-variant', 'coverage-family', 'coverage-verification', 'coverage-sources']);
      const count = extraErrors.filter((e) => coverageCodes.has(e.code)).length;
      if (count) {
        metaCheck.status = 'fail';
        metaCheck.errorCount = count;
        metaCheck.detail = `${count} 个问题`;
      }
    }
  }
  return result;
}

/**
 * 提交前校验：以「当前 Git Tree + 本次变更」构造虚拟仓库，完整执行
 * Schema、引用、文件、许可证、字体元数据与字符覆盖校验。
 */
export async function preparePlan(plan: OperationPlan, deps: PipelineDeps = {}): Promise<PreparedPlan> {
  const requestDeps: RequestDeps = { ...(deps.requestDeps ?? {}), fetchImpl: deps.fetchImpl ?? fetch };
  await assertPrivateRepo(requestDeps);
  const { headSha, files: baseFiles } = await readBaseTree(requestDeps);
  const schema = deps.schema ?? (await loadSchema(requestDeps));
  const finalPlan = withChangelog(plan);
  const virtual = new VirtualRepo(baseFiles, finalPlan.changes);

  // 许可证原文：变更中的直接取内存内容，其余从 Raw 拉取
  const licenseFiles = new Map<string, LicenseFileInfo>();
  const licensePaths = [...new Set(finalPlan.manifest.fonts.map((f) => f.license?.file).filter(Boolean))];
  const missingLicensePaths: string[] = [];
  const licenseResults = await Promise.all(
    licensePaths.map(async (path): Promise<{ path: string; info?: LicenseFileInfo; missing?: boolean }> => {
      const local = virtual.bytes(path);
      if (local) {
        return { path, info: { text: new TextDecoder().decode(local), sha256: await sha256Hex(local) } };
      }
      try {
        const bytes = await readRepoFileBytes(path, requestDeps);
        return { path, info: { text: new TextDecoder().decode(bytes), sha256: await sha256Hex(bytes) } };
      } catch {
        return { path, missing: true };
      }
    }),
  );
  for (const item of licenseResults) {
    if (item.missing || !item.info) missingLicensePaths.push(item.path);
    else licenseFiles.set(item.path, item.info);
  }

  // 本次新增 / 修改的字体文件：本地解析并计算真实 SHA-256
  const parsedFonts = new Map<string, ParsedFont>();
  const actualHashes = new Map<string, string>();
  const parseErrors: ValidationIssue[] = [];
  let validationMissingProfile: ValidationIssue | null = null;
  for (const change of finalPlan.changes) {
    if (change.kind !== 'upsert' || !change.path.startsWith('fonts/') || !change.bytes) continue;
    const bytes = change.bytes;
    actualHashes.set(change.path, await sha256Hex(bytes));
    try {
      parsedFonts.set(
        change.path,
        parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer),
      );
    } catch (e) {
      parseErrors.push({
        level: 'error',
        code: 'font-parse',
        message: `字体文件无法解析：${change.path}：${(e as Error).message}`,
        path: change.path,
      });
    }
  }

  const [readingProfile, verification, sources] = await Promise.all([
    readCoverageJson<ReadingProfile>(READING_PROFILE_PATH, virtual, requestDeps),
    readCoverageJson<CoverageVerification>(COVERAGE_VERIFICATION_PATH, virtual, requestDeps),
    readCoverageJson<CoverageSources>(COVERAGE_SOURCES_PATH, virtual, requestDeps),
  ]);
  if (!readingProfile) {
    validationMissingProfile = {
      level: 'error',
      code: 'coverage-profile',
      message: `无法读取字符覆盖基准文件：${READING_PROFILE_PATH}`,
      path: READING_PROFILE_PATH,
    };
  }

  const validation = await validateCatalog({
    manifest: finalPlan.manifest,
    licensesIndex: finalPlan.licensesIndex,
    schema: extendSchemaForPrivateLicenses(schema),
    files: virtual,
    parsedFonts,
    licenseFiles,
    actualHashes,
    readingProfile,
    verification,
    sources,
  });

  for (const path of missingLicensePaths) {
    validation.errors.push({
      level: 'error',
      code: 'license-missing',
      message: `无法读取许可证原文进行校验：${path}`,
      path,
    });
  }
  if (validationMissingProfile) validation.errors.push(validationMissingProfile);
  if (parseErrors.length) validation.errors.push(...parseErrors);
  if (validation.errors.length) {
    validation.ok = false;
    const codes = validation.errors.map((e) => e.code);
    for (const check of validation.checks) {
      if (check.status === 'pass' && check.id === 'hashes' && codes.includes('font-parse')) {
        check.status = 'fail';
        check.errorCount = codes.filter((c) => c === 'font-parse').length;
        check.detail = `${check.errorCount} 个问题`;
      }
      if (check.status === 'pass' && check.id === 'coverageMeta' && codes.includes('coverage-profile')) {
        check.status = 'fail';
        check.errorCount = codes.filter((c) => c === 'coverage-profile').length;
        check.detail = `${check.errorCount} 个问题`;
      }
    }
  }

  return { plan: finalPlan, baseHead: headSha, baseFiles, changes: finalPlan.changes, validation };
}

export interface ExecuteResult {
  commit: CommitResult;
  validation: ValidationResult;
}

/** 校验通过后，通过 Git Database API 单次原子提交。并发修改会抛出 ConflictError 而不会覆盖。 */
export async function executePlan(
  plan: OperationPlan,
  opts: {
    deps?: PipelineDeps;
    onProgress?: (p: CommitProgress) => void;
    onValidated?: (prepared: PreparedPlan) => void;
  } = {},
): Promise<ExecuteResult> {
  const prepared = await preparePlan(plan, opts.deps);
  opts.onValidated?.(prepared);
  if (!prepared.validation.ok) throw new ValidationFailedError(prepared.validation.errors);
  const commit = await commitChanges(
    {
      message: `${plan.commitMessage} [catalog v${prepared.plan.manifest.catalogVersion}]`,
      changes: prepared.changes,
      expectedHead: prepared.baseHead,
      onProgress: opts.onProgress,
    },
    { fetchImpl: opts.deps?.fetchImpl, token: opts.deps?.requestDeps?.token, signal: opts.deps?.requestDeps?.signal },
  );
  return { commit, validation: prepared.validation };
}

/** 读取文件文本（用于 CHANGELOG 等），失败时返回空字符串。 */
export async function readRepoText(path: string, deps: RequestDeps = {}): Promise<string> {
  try {
    return await readRepoFileText(path, deps);
  } catch {
    return '';
  }
}

/** 读取仓库文件字节（分类迁移用），失败时抛出明确错误。 */
export async function readRepoBytes(path: string, deps: RequestDeps = {}): Promise<Uint8Array> {
  return readRepoFileBytes(path, deps);
}

/** 读取远端 HEAD 与提交列表等仓库概览信息。 */
export async function fetchRepoHead(deps: RequestDeps = {}): Promise<string> {
  return getHeadSha(undefined, deps);
}

export async function fetchLatestCommitMessage(deps: RequestDeps = {}): Promise<string> {
  const head = await getHeadSha(undefined, deps);
  const commit = await githubRequest<{ message: string }>(`/repos/${REPO_FULL_NAME}/git/commits/${head}`, {}, deps);
  return commit.message;
}

export { ConflictError };
