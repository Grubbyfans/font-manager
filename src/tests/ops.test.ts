import { describe, expect, it } from 'vitest';
import {
  OperationError,
  familyImpact,
  planAddFont,
  planAddVariant,
  planDeleteFamily,
  planDeleteFamilies,
  familiesImpact,
  planDeleteVariant,
  planEditFont,
  planReplaceVariant,
  planSetFontDisabled,
  planSetFontsDisabled,
  withChangelog,
  type AddFontDraft,
  type OpContext,
  type OperationPlan,
} from '../lib/ops';
import type { ParsedFont } from '../lib/fontParser';
import { VirtualRepo, assertSafeChanges, PathSafetyError, type FileChange } from '../lib/repo';
import { validateCatalog, type LicenseFileInfo, type ValidationResult } from '../lib/validation';
import { sha256Hex } from '../lib/sha256';
import { extendSchemaForPrivateLicenses } from '../lib/pipeline';
import type { Manifest } from '../types';
import {
  buildRealBaseFiles,
  loadRealCoverageState,
  loadRealLicensesIndex,
  loadRealManifest,
  loadRealSchema,
  readRepoBytes,
  readRepoText,
} from './helpers';

const REUSE_OFL_TEXT = readRepoText('licenses', 'OFL', 'literata-OFL.txt');
const OFL_TEXT = 'SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007\n\nCopyright 2026 Demo Author. All rights reserved.\n\nThis demo license text is unique to the synthetic test font.\n';
const IPA_TEXT = 'IPA Font License Agreement v1.0\n\nCopyright 2026 Demo Author.\n\nUnique synthetic IPA text for tests.\n';
const CHANGELOG = readRepoText('CHANGELOG.md');

function fakeBytes(seed: number, size = 96): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) bytes[i] = (seed * 37 + i * 11) & 0xff;
  return bytes;
}

function makeParsed(overrides: Partial<ParsedFont> = {}, extraText = ''): ParsedFont {
  const chars = new Set([...`Hello你好静读，让阅读回归简单。${extraText}`].map((c) => c.codePointAt(0)!));
  return {
    format: 'ttf',
    weight: 400,
    italic: false,
    variable: false,
    cmap: chars,
    mappedCodePoints: chars.size,
    ...overrides,
  };
}

function parsedForFont(manifest: Manifest, fontId: string, overrides: Partial<ParsedFont> = {}): ParsedFont {
  const font = manifest.fonts.find((f) => f.id === fontId)!;
  return makeParsed(overrides, `${font.preview.latin}${font.preview.chinese ?? ''}`);
}

function makeCtx(overrides: Partial<OpContext> = {}): OpContext {
  return {
    manifest: loadRealManifest(),
    licensesIndex: loadRealLicensesIndex(),
    coverage: loadRealCoverageState(),
    now: new Date('2026-12-30T04:00:00Z'),
    readText: (path) => (path === 'CHANGELOG.md' ? CHANGELOG : undefined),
    ...overrides,
  };
}

function baseDraft(): AddFontDraft {
  return {
    id: 'demo-sans',
    family: 'Demo Sans',
    displayName: '演示黑体',
    category: 'chinese',
    description: '用于测试的演示字体',
    author: 'Demo Author',
    sourceUrl: 'https://example.com/demo',
    originalDownloadUrl: 'https://example.com/demo/release',
    preview: { latin: 'Hello', chinese: '你好' },
    license: { name: 'OFL-1.1', evidence: '官方仓库随字体发布的 OFL 原文，允许再分发。', text: OFL_TEXT },
    sourceVerification: {
      officialSource: 'https://example.com/demo',
      documents: [{ url: 'https://example.com/demo/OFL.txt', sha256: 'b'.repeat(64) }],
      review: '已核对官方仓库许可证原文与上传文件一致。',
    },
    variants: [{ filename: 'DemoSans-Regular.ttf', bytes: fakeBytes(1), parsed: makeParsed() }],
    redistributableConfirmed: true,
  };
}

async function validatePlan(
  plan: OperationPlan,
  opts: { parsedFonts?: Map<string, ParsedFont>; baseManifest?: Manifest } = {},
): Promise<ValidationResult> {
  const baseManifest = opts.baseManifest ?? loadRealManifest();
  const baseIndex = loadRealLicensesIndex();
  const baseFiles = buildRealBaseFiles(baseManifest, baseIndex);
  const files = new VirtualRepo(baseFiles, plan.changes);
  const licenseFiles = new Map<string, LicenseFileInfo>();
  for (const font of plan.manifest.fonts) {
    const path = font.license.file;
    if (licenseFiles.has(path)) continue;
    const local = files.text(path);
    if (local !== undefined) {
      licenseFiles.set(path, { text: local, sha256: await sha256Hex(new TextEncoder().encode(local)) });
    } else {
      const bytes = readRepoBytes(path);
      licenseFiles.set(path, { text: new TextDecoder().decode(bytes), sha256: await sha256Hex(bytes) });
    }
  }
  const actualHashes = new Map<string, string>();
  for (const change of plan.changes) {
    if (change.kind === 'upsert' && change.path.startsWith('fonts/') && change.bytes) {
      actualHashes.set(change.path, await sha256Hex(change.bytes));
    }
  }
  return validateCatalog({
    manifest: plan.manifest,
    licensesIndex: plan.licensesIndex,
    schema: extendSchemaForPrivateLicenses(loadRealSchema()),
    files,
    parsedFonts: opts.parsedFonts,
    licenseFiles,
    actualHashes,
    readingProfile: loadRealCoverageState().profile,
    verification: plan.verification,
    sources: plan.sources,
  });
}

function paths(plan: OperationPlan): string[] {
  return plan.changes.map((c) => `${c.kind}:${c.path}`).sort();
}

describe('新增字体 planAddFont', () => {
  it('自动生成路径、SHA-256、许可证文件与 manifest / licenses.json / CHANGELOG 变更，并通过完整校验', async () => {
    const ctx = makeCtx();
    const plan = await planAddFont(ctx, baseDraft());
    const font = plan.manifest.fonts.find((f) => f.id === 'demo-sans')!;
    const variant = font.variants[0];

    expect(variant.file).toBe('fonts/chinese/demo-sans/DemoSans-Regular.ttf');
    expect(variant.url).toBe(`${ctx.manifest.rawBaseUrl}${variant.file}`);
    expect(variant.size).toBe(96);
    expect(variant.sha256).toBe(await sha256Hex(fakeBytes(1)));
    expect(variant.variable).toBe(false);
    expect(font.license.file).toBe('licenses/OFL/demo-sans-OFL.txt');
    expect(plan.manifest.catalogVersion).toBe(ctx.manifest.catalogVersion + 1);
    expect(plan.manifest.updatedAt).toBe('2026-12-30T04:00:00Z');
    expect(plan.licensesIndex.fonts['demo-sans']).toMatchObject({
      font: 'Demo Sans',
      license: 'OFL-1.1',
      file: 'licenses/OFL/demo-sans-OFL.txt',
      sha256: await sha256Hex(new TextEncoder().encode(OFL_TEXT)),
    });
    expect(plan.changelog).toContain(`## [catalog v${ctx.manifest.catalogVersion + 1}] - 2026-12-30`);
    expect(plan.changelog).toContain('## [1.0.0] - 2026-12-29');
    expect(plan.commitMessage).toContain('新增字体');

    const finalPlan = withChangelog(plan);
    expect(paths(finalPlan)).toEqual(
      [
        'upsert:CHANGELOG.md',
        'upsert:coverage/sources.json',
        'upsert:coverage/verification.json',
        'upsert:fonts/chinese/demo-sans/DemoSans-Regular.ttf',
        'upsert:licenses/OFL/demo-sans-OFL.txt',
        'upsert:licenses/licenses.json',
        'upsert:manifest.json',
      ].sort(),
    );

    const parsedFonts = new Map([[variant.file, makeParsed()]]);
    const res = await validatePlan(finalPlan, { parsedFonts });
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.stats.families).toBe(ctx.manifest.fonts.length + 1);
  });

  it('许可证原文与已有文件完全相同时复用已有许可证文件', async () => {
    const plan = await planAddFont(makeCtx(), baseDraft());
    expect(plan.licensesIndex.fonts['demo-sans'].file).toBe('licenses/OFL/demo-sans-OFL.txt');

    const draft = baseDraft();
    draft.id = 'demo-serif';
    draft.family = 'Demo Serif';
    draft.displayName = '演示宋体';
    draft.variants = [{ filename: 'DemoSerif-Regular.ttf', bytes: fakeBytes(2), parsed: makeParsed() }];
    // literata 的 OFL 原文已经存在，新字体使用同一份原文应复用
    draft.license.text = REUSE_OFL_TEXT;
    const plan2 = await planAddFont(makeCtx(), draft);
    expect(plan2.licensesIndex.fonts['demo-serif'].file).toBe('licenses/OFL/literata-OFL.txt');
    expect(plan2.changes.some((c) => c.path.startsWith('licenses/OFL/'))).toBe(false);

    const finalPlan = withChangelog(plan2);
    const res = await validatePlan(finalPlan, {
      parsedFonts: new Map([['fonts/chinese/demo-serif/DemoSerif-Regular.ttf', makeParsed()]]),
    });
    expect(res.errors).toEqual([]);
  });

  it('可变字体记录 defaultWeight 与 axes，并支持自定义目标字重', async () => {
    const draft = baseDraft();
    draft.variants = [
      {
        filename: 'DemoSans-Variable.ttf',
        bytes: fakeBytes(3),
        parsed: makeParsed({
          weight: 100,
          variable: true,
          defaultWeight: 100,
          axes: [{ tag: 'wght', min: 100, default: 100, max: 900 }],
        }),
        targetWeight: 400,
      },
    ];
    const plan = await planAddFont(makeCtx(), draft);
    const variant = plan.manifest.fonts.find((f) => f.id === 'demo-sans')!.variants[0];
    expect(variant.variable).toBe(true);
    expect(variant.weight).toBe(400);
    expect(variant.defaultWeight).toBe(100);
    expect(variant.axes).toEqual([{ tag: 'wght', min: 100, default: 100, max: 900 }]);
    const res = await validatePlan(withChangelog(plan), {
      parsedFonts: new Map([[variant.file, makeParsed({ weight: 100, variable: true, defaultWeight: 100, axes: variant.axes })]]),
    });
    expect(res.errors).toEqual([]);
  });

  it('拒绝非法 ID、重复 ID、无文件、缺失许可证关键文本', async () => {
    // 个人私有仓库不再强制公开再分发审批
    const privateDraft = { ...baseDraft(), license: { ...baseDraft().license, name: '个人私有使用', text: 'Copyright 2026 Private Only. No redistribution.' } };
    const privatePlan = await planAddFont(makeCtx({ licensesIndex: { ...loadRealLicensesIndex(), licenseDefinitions: {
      ...loadRealLicensesIndex().licenseDefinitions,
      '个人私有使用': { name: '个人私有使用', url: 'https://github.com/Grubbyfans/fronts', redistributable: false, osiApproved: false },
    } } }), privateDraft);
    expect(privatePlan.manifest.fonts.at(-1)!.license.redistributable).toBe(false);

    await expect(planAddFont(makeCtx(), { ...baseDraft(), id: 'Bad_ID' })).rejects.toThrow(OperationError);
    await expect(planAddFont(makeCtx(), { ...baseDraft(), id: 'literata' })).rejects.toThrow(/已存在/);
    await expect(planAddFont(makeCtx(), { ...baseDraft(), variants: [] })).rejects.toThrow(/至少上传一个字体文件/);
    const draft = baseDraft();
    draft.license.text = 'not a license';
    await expect(planAddFont(makeCtx(), draft)).rejects.toThrow(/关键文本/);
  });

  it('拒绝与现有字体 SHA-256 重复的文件', async () => {
    const manifest = loadRealManifest();
    const existing = manifest.fonts[0].variants[0];
    const draft = baseDraft();
    draft.variants = [{ filename: 'Same.ttf', bytes: fakeBytes(4), parsed: makeParsed() }];
    const first = await planAddFont(makeCtx(), draft);
    // 把第一份文件的哈希塞进现有 manifest，模拟重复内容
    manifest.fonts[0].variants[0] = { ...existing, sha256: first.manifest.fonts.at(-1)!.variants[0].sha256 };
    await expect(planAddFont(makeCtx({ manifest }), draft)).rejects.toThrow(/SHA-256 相同/);
  });
});

describe('编辑字体 planEditFont', () => {
  it('只修改传入的字段，并保留 catalogVersion 递增与历史 CHANGELOG', async () => {
    const plan = await planEditFont(makeCtx(), 'literata', {
      displayName: 'Literata 阅读体',
      description: '更新后的简介',
      preview: { latin: 'Hello', chinese: null },
    });
    const font = plan.manifest.fonts.find((f) => f.id === 'literata')!;
    expect(font.displayName).toBe('Literata 阅读体');
    expect(font.description).toBe('更新后的简介');
    expect(font.preview.chinese).toBeUndefined();
    expect(font.variants).toHaveLength(6);
    expect(plan.manifest.catalogVersion).toBe(loadRealManifest().catalogVersion + 1);
    const res = await validatePlan(withChangelog(plan));
    expect(res.errors).toEqual([]);
  });

  it('修改分类时同步移动全部字体文件并更新 URL', async () => {
    const manifest = loadRealManifest();
    const source = manifest.fonts.find((f) => f.id === 'fira-mono')!;
    const bytesByPath = new Map<string, Uint8Array>();
    for (const v of source.variants) bytesByPath.set(v.file, fakeBytes(v.size % 251 + 1));

    const plan = await planEditFont(
      makeCtx({ manifest, readBytes: async (path) => bytesByPath.get(path)! }),
      'fira-mono',
      { category: 'english' },
    );
    const font = plan.manifest.fonts.find((f) => f.id === 'fira-mono')!;
    expect(font.category).toBe('english');
    for (const v of font.variants) {
      expect(v.file).toMatch(/^fonts\/english\/fira-mono\//);
      expect(v.url).toBe(manifest.rawBaseUrl + v.file);
      expect(plan.changes.some((c) => c.kind === 'upsert' && c.path === v.file)).toBe(true);
    }
    for (const old of source.variants) {
      expect(plan.changes.some((c) => c.kind === 'delete' && c.path === old.file)).toBe(true);
    }
    expect(plan.changes.some((c) => c.kind === 'delete' && c.path.startsWith('fonts/mono/'))).toBe(true);
  });

  it('静态字体不允许直接修改字重；可变字体可修改目标字重与变体 ID', async () => {
    await expect(planEditFont(makeCtx(), 'literata', { variants: [{ id: 'regular', weight: 500 }] })).rejects.toThrow(
      /静态字体/,
    );
    const plan = await planEditFont(makeCtx(), 'noto-sans-sc', {
      variants: [{ id: 'regular', newId: 'variable', weight: 450 }],
    });
    const v = plan.manifest.fonts.find((f) => f.id === 'noto-sans-sc')!.variants[0];
    expect(v.id).toBe('variable');
    expect(v.weight).toBe(450);
    expect(plan.changes.some((c) => c.path === 'fonts/chinese/noto-sans-sc/NotoSansSC-Variable.ttf' && c.kind === 'upsert')).toBe(false);
  });

  it('更换许可证类型：必须提供新原文，同步更新 licenses.json 并删除不再引用的旧许可证', async () => {
    await expect(planEditFont(makeCtx(), 'lxgw-wenkai', { license: { name: 'IPA-1.0' } })).rejects.toThrow(/必须同时提供/);

    const plan = await planEditFont(makeCtx(), 'lxgw-wenkai', {
      license: { name: 'IPA-1.0', text: IPA_TEXT, copyrightNotice: 'Copyright 2021 LXGW' },
    });
    const font = plan.manifest.fonts.find((f) => f.id === 'lxgw-wenkai')!;
    expect(font.license.name).toBe('IPA-1.0');
    expect(font.license.file).toBe('licenses/IPA/lxgw-wenkai-IPA.md');
    expect(plan.licensesIndex.fonts['lxgw-wenkai']).toMatchObject({
      license: 'IPA-1.0',
      file: 'licenses/IPA/lxgw-wenkai-IPA.md',
      copyrightNotice: 'Copyright 2021 LXGW',
    });
    expect(plan.changes.some((c) => c.kind === 'upsert' && c.path === 'licenses/IPA/lxgw-wenkai-IPA.md')).toBe(true);
    expect(plan.changes.some((c) => c.kind === 'delete' && c.path === 'licenses/OFL/lxgw-wenkai-OFL.txt')).toBe(true);
    const res = await validatePlan(withChangelog(plan));
    expect(res.errors).toEqual([]);
  });
});

describe('禁用 / 启用字体 planSetFontDisabled', () => {
  it('禁用时写入 disabled: true，启用时移除字段，并通过 Schema 与资源校验', async () => {
    const disabledPlan = await planSetFontDisabled(makeCtx(), 'literata', true);
    const disabledFont = disabledPlan.manifest.fonts.find((f) => f.id === 'literata')!;
    expect(disabledFont.disabled).toBe(true);
    expect(disabledPlan.kind).toBe('disable-font');
    expect(disabledPlan.commitMessage).toContain('禁用字体');
    const res = await validatePlan(withChangelog(disabledPlan));
    expect(res.errors).toEqual([]);

    const enabledPlan = await planSetFontDisabled(
      makeCtx({ manifest: disabledPlan.manifest }),
      'literata',
      false,
    );
    expect(enabledPlan.manifest.fonts.find((f) => f.id === 'literata')!.disabled).toBeUndefined();
    expect(enabledPlan.kind).toBe('enable-font');
    expect(enabledPlan.commitMessage).toContain('启用字体');
  });

  it('状态未变化或字体不存在时报错', async () => {
    await expect(planSetFontDisabled(makeCtx(), 'literata', false)).rejects.toThrow(/已经处于启用状态/);
    await expect(planSetFontDisabled(makeCtx(), 'not-exists', true)).rejects.toThrow(/字体不存在/);
  });

  it('批量禁用多个字体只生成一次提交计划并跳过已处于目标状态的字体', async () => {
    const ctx = makeCtx();
    const ids = ['literata', 'noto-serif', 'noto-sans-sc'];
    const plan = await planSetFontsDisabled(ctx, ids, true);
    expect(plan.kind).toBe('disable-font');
    expect(plan.changes.filter((c) => c.path === 'manifest.json')).toHaveLength(1);
    expect(plan.changes.filter((c) => c.path === 'coverage/verification.json')).toHaveLength(1);
    expect(plan.manifest.catalogVersion).toBe(ctx.manifest.catalogVersion + 1);
    expect(plan.commitMessage).toContain('批量禁用 3 个字体');
    expect(plan.changelog).toContain('批量禁用 3 个字体');
    for (const id of ids) {
      expect(plan.manifest.fonts.find((f) => f.id === id)!.disabled).toBe(true);
    }
    const res = await validatePlan(withChangelog(plan));
    expect(res.errors).toEqual([]);

    // 已处于启用状态的 noto-sans-mono 跳过，只启用 literata
    const plan2 = await planSetFontsDisabled(
      makeCtx({ manifest: plan.manifest }),
      ['literata', 'noto-sans-mono'],
      false,
    );
    expect(plan2.kind).toBe('enable-font');
    expect(plan2.manifest.fonts.find((f) => f.id === 'literata')!.disabled).toBeUndefined();
    expect(plan2.manifest.fonts.find((f) => f.id === 'noto-sans-mono')!.disabled).toBeUndefined();
    expect(plan2.commitMessage).toContain('启用字体');
  });

  it('批量操作未选择字体或所选字体均已处于目标状态时报错', async () => {
    await expect(planSetFontsDisabled(makeCtx(), [], true)).rejects.toThrow(/请选择/);
    await expect(planSetFontsDisabled(makeCtx(), ['literata', 'noto-serif'], false)).rejects.toThrow(
      /均已处于启用状态/,
    );
  });
});

describe('替换文件、增删变体', () => {
  it('替换变体文件：同路径覆盖并更新 SHA-256 / 大小 / 字重，校验通过', async () => {
    const manifest = loadRealManifest();
    const font = manifest.fonts.find((f) => f.id === 'literata')!;
    const variant = font.variants.find((v) => v.id === 'regular')!;
    const bytes = fakeBytes(9, 200);
    const parsed = parsedForFont(manifest, 'literata', { weight: 450 });
    const plan = await planReplaceVariant(makeCtx({ manifest }), {
      fontId: 'literata',
      variantId: 'regular',
      bytes,
      parsed,
    });
    const next = plan.manifest.fonts.find((f) => f.id === 'literata')!.variants.find((v) => v.id === 'regular')!;
    expect(next.file).toBe(variant.file);
    expect(next.size).toBe(200);
    expect(next.sha256).toBe(await sha256Hex(bytes));
    expect(next.weight).toBe(450);
    expect(paths(plan)).toContain(`upsert:${variant.file}`);
    expect(paths(plan)).not.toContain(`delete:${variant.file}`);
    const res = await validatePlan(withChangelog(plan), { parsedFonts: new Map([[variant.file, parsed]]) });
    expect(res.errors).toEqual([]);
  });

  it('替换为不同文件名时新增文件并删除旧文件', async () => {
    const manifest = loadRealManifest();
    const bytes = fakeBytes(10, 120);
    const parsed = parsedForFont(manifest, 'literata', { weight: 400 });
    const plan = await planReplaceVariant(makeCtx({ manifest }), {
      fontId: 'literata',
      variantId: 'regular',
      filename: 'Literata-Regular-v2.ttf',
      bytes,
      parsed,
    });
    expect(paths(plan)).toContain('upsert:fonts/english/literata/Literata-Regular-v2.ttf');
    expect(paths(plan)).toContain('delete:fonts/english/literata/Literata-Regular.ttf');
    const res = await validatePlan(withChangelog(plan), {
      parsedFonts: new Map([['fonts/english/literata/Literata-Regular-v2.ttf', parsed]]),
    });
    expect(res.errors).toEqual([]);
  });

  it('替换时拒绝扩展名与格式不一致、拒绝与其他文件 SHA-256 重复', async () => {
    const manifest = loadRealManifest();
    const parsed = makeParsed();
    await expect(
      planReplaceVariant(makeCtx({ manifest }), {
        fontId: 'literata',
        variantId: 'regular',
        filename: 'bad.otf',
        bytes: fakeBytes(11),
        parsed,
      }),
    ).rejects.toThrow(/扩展名/);

    const draft = baseDraft();
    const added = await planAddFont(makeCtx(), draft);
    await expect(
      planReplaceVariant(makeCtx({ manifest: added.manifest }), {
        fontId: 'literata',
        variantId: 'regular',
        filename: 'Literata-Regular.ttf',
        bytes: fakeBytes(1),
        parsed: parsedForFont(added.manifest, 'literata'),
      }),
    ).rejects.toThrow(/SHA-256 相同/);
  });

  it('新增字重：生成变体 ID，拒绝重复变体 ID，校验通过', async () => {
    const manifest = loadRealManifest();
    const bytes = fakeBytes(12, 150);
    const parsed = parsedForFont(manifest, 'lxgw-wenkai', { weight: 700 });
    const plan = await planAddVariant(makeCtx({ manifest }), {
      fontId: 'lxgw-wenkai',
      filename: 'LXGWWenKai-Bold.ttf',
      bytes,
      parsed,
    });
    const font = plan.manifest.fonts.find((f) => f.id === 'lxgw-wenkai')!;
    expect(font.variants.map((v) => v.id)).toContain('bold');
    expect(font.variants.find((v) => v.id === 'bold')!.file).toBe('fonts/chinese/lxgw-wenkai/LXGWWenKai-Bold.ttf');
    const res = await validatePlan(withChangelog(plan), {
      parsedFonts: new Map([['fonts/chinese/lxgw-wenkai/LXGWWenKai-Bold.ttf', parsed]]),
    });
    expect(res.errors).toEqual([]);

    await expect(
      planAddVariant(makeCtx({ manifest }), {
        fontId: 'lxgw-wenkai',
        filename: 'LXGWWenKai-Medium2.ttf',
        bytes: fakeBytes(13),
        parsed: parsedForFont(manifest, 'lxgw-wenkai', { weight: 500 }),
      }),
    ).rejects.toThrow(/变体 ID 已存在/);
  });

  it('删除单个变体：只删除该文件，保留其他字重；唯一变体不允许单独删除', async () => {
    const manifest = loadRealManifest();
    const plan = await planDeleteVariant(makeCtx({ manifest }), 'lxgw-wenkai', 'medium');
    const font = plan.manifest.fonts.find((f) => f.id === 'lxgw-wenkai')!;
    expect(font.variants.map((v) => v.id)).toEqual(['regular']);
    expect(paths(plan)).toContain('delete:fonts/chinese/lxgw-wenkai/LXGWWenKai-Medium.ttf');
    expect(paths(plan)).not.toContain('delete:fonts/chinese/lxgw-wenkai/LXGWWenKai-Regular.ttf');
    const res = await validatePlan(withChangelog(plan));
    expect(res.errors).toEqual([]);

    await expect(planDeleteVariant(makeCtx({ manifest }), 'lxgw-wenkai-screen', 'regular')).rejects.toThrow(
      /唯一的变体/,
    );
  });
});

describe('删除字体家族 planDeleteFamily', () => {
  it('删除家族及其专属许可证文件，并同步移除 licenses.json 记录，校验通过', async () => {
    const manifest = loadRealManifest();
    const impact = familyImpact(manifest, 'lxgw-wenkai');
    expect(impact.files).toHaveLength(2);
    expect(impact.licenseWillDelete).toBe(true);
    expect(impact.licenseSharedWith).toEqual([]);

    const plan = await planDeleteFamily(makeCtx({ manifest }), 'lxgw-wenkai');
    expect(plan.manifest.fonts.some((f) => f.id === 'lxgw-wenkai')).toBe(false);
    expect(plan.licensesIndex.fonts['lxgw-wenkai']).toBeUndefined();
    expect(paths(withChangelog(plan))).toEqual(
      [
        'delete:fonts/chinese/lxgw-wenkai/LXGWWenKai-Regular.ttf',
        'delete:fonts/chinese/lxgw-wenkai/LXGWWenKai-Medium.ttf',
        'delete:licenses/OFL/lxgw-wenkai-OFL.txt',
        'upsert:CHANGELOG.md',
        'upsert:coverage/sources.json',
        'upsert:coverage/verification.json',
        'upsert:licenses/licenses.json',
        'upsert:manifest.json',
      ].sort(),
    );
    const res = await validatePlan(withChangelog(plan));
    expect(res.errors).toEqual([]);
    expect(res.stats.families).toBe(manifest.fonts.length - 1);
  });

  it('共用许可证文件不会被误删', async () => {
    const manifest = loadRealManifest();
    const impact = familyImpact(manifest, 'noto-serif');
    expect(impact.licenseFile).toBe('licenses/OFL/noto-serif-OFL.txt');
    expect(impact.licenseSharedWith).toEqual(['noto-sans-mono']);
    expect(impact.licenseWillDelete).toBe(false);

    const plan = await planDeleteFamily(makeCtx({ manifest }), 'noto-serif');
    expect(plan.changes.some((c) => c.kind === 'delete' && c.path === 'licenses/OFL/noto-serif-OFL.txt')).toBe(false);
    expect(plan.manifest.fonts.find((f) => f.id === 'noto-sans-mono')!.license.file).toBe('licenses/OFL/noto-serif-OFL.txt');
    const res = await validatePlan(withChangelog(plan));
    expect(res.errors).toEqual([]);
  });

  it('不允许删除最后一个字体家族', async () => {
    const manifest = loadRealManifest();
    manifest.fonts = [manifest.fonts[0]];
    await expect(planDeleteFamily(makeCtx({ manifest }), manifest.fonts[0].id)).rejects.toThrow(/至少需要保留/);
  });

  it('批量删除多个字体家族合并为一次提交，共用许可证仅在无人引用时删除', async () => {
    const manifest = loadRealManifest();
    const plan = await planDeleteFamilies(makeCtx({ manifest }), ['noto-serif', 'noto-sans-mono']);
    expect(plan.kind).toBe('delete-family');
    expect(plan.changes.filter((c) => c.path === 'manifest.json')).toHaveLength(1);
    expect(plan.changes.filter((c) => c.path === 'licenses/licenses.json')).toHaveLength(1);
    expect(
      plan.changes.filter((c) => c.path === 'licenses/OFL/noto-serif-OFL.txt' && c.kind === 'delete'),
    ).toHaveLength(1);
    expect(plan.manifest.fonts.some((f) => f.id === 'noto-serif' || f.id === 'noto-sans-mono')).toBe(false);
    expect(plan.licensesIndex.fonts['noto-serif']).toBeUndefined();
    expect(plan.licensesIndex.fonts['noto-sans-mono']).toBeUndefined();
    expect(plan.commitMessage).toContain('批量删除 2 个字体家族');
    const res = await validatePlan(withChangelog(plan));
    expect(res.errors).toEqual([]);
  });

  it('批量删除时保留仍被其他字体使用的共用许可证', async () => {
    const manifest = loadRealManifest();
    const impact = familiesImpact(manifest, ['noto-sans-mono']);
    expect(impact.licensesToDelete).toEqual([]);
    expect(impact.licensesToKeep).toEqual([
      { file: 'licenses/OFL/noto-serif-OFL.txt', sharedWith: ['noto-serif'] },
    ]);
    const plan = await planDeleteFamilies(makeCtx({ manifest }), ['noto-sans-mono']);
    expect(plan.changes.some((c) => c.path === 'licenses/OFL/noto-serif-OFL.txt')).toBe(false);
  });

  it('不允许批量删除全部字体家族', async () => {
    const manifest = loadRealManifest();
    await expect(
      planDeleteFamilies(makeCtx({ manifest }), manifest.fonts.map((f) => f.id)),
    ).rejects.toThrow(/至少需要保留/);
  });
});

describe('路径安全白名单', () => {
  it('禁止写入或删除根目录文件、脚本、Schema、工作流、网站源码', () => {
    const bytes = new TextEncoder().encode('x');
    const bad: FileChange[] = [
      { path: 'README.md', kind: 'upsert', bytes },
      { path: 'manifest.schema.json', kind: 'upsert', bytes },
      { path: 'README.md', kind: 'delete' },
      { path: 'manifest.json', kind: 'delete' },
      { path: 'CHANGELOG.md', kind: 'delete' },
      { path: 'scripts/validate_catalog.py', kind: 'delete' },
      { path: '.github/workflows/validate.yml', kind: 'delete' },
      { path: 'website/src/main.tsx', kind: 'upsert', bytes },
      { path: 'licenses/licenses.json', kind: 'delete' },
      { path: 'fonts/chinese/../README.md', kind: 'upsert', bytes },
      { path: '/fonts/chinese/demo/Demo.ttf', kind: 'upsert', bytes },
      { path: 'fonts/chinese/demo/Demo.ttf', kind: 'upsert', bytes: new Uint8Array() },
    ];
    for (const change of bad) {
      expect(() => assertSafeChanges([change]), JSON.stringify(change)).toThrow(PathSafetyError);
    }
  });

  it('允许字体 / 许可证文件与 manifest、licenses.json、CHANGELOG 的合法变更', () => {
    const bytes = new TextEncoder().encode('x');
    expect(() =>
      assertSafeChanges([
        { path: 'fonts/chinese/demo-sans/Demo.ttf', kind: 'upsert', bytes },
        { path: 'fonts/chinese/demo-sans/Demo-Other.ttf', kind: 'delete' },
        { path: 'licenses/OFL/demo-sans-OFL.txt', kind: 'upsert', bytes },
        { path: 'licenses/IPA/demo-sans-IPA.md', kind: 'delete' },
        { path: 'manifest.json', kind: 'upsert', bytes },
        { path: 'licenses/licenses.json', kind: 'upsert', bytes },
        { path: 'CHANGELOG.md', kind: 'upsert', bytes },
      ]),
    ).not.toThrow();
    expect(() =>
      assertSafeChanges([
        { path: 'manifest.json', kind: 'upsert', bytes },
        { path: 'manifest.json', kind: 'upsert', bytes },
      ]),
    ).toThrow(/重复/);
  });
});
