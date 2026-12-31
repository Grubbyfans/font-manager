import { describe, expect, it } from 'vitest';
import {
  makeSfntFont, loadRealManifest, loadRealLicensesIndex, loadRealCoverageState,
  loadRealSchema, buildRealBaseFiles, readRepoBytes,
} from './helpers';
import { buildAddFontDraft, recognizeFiles, safePreviewText } from '../lib/uploadRecognition';
import { planAddFont, withChangelog } from '../lib/ops';
import { extendSchemaForPrivateLicenses } from '../lib/pipeline';
import { VirtualRepo } from '../lib/repo';
import { validateCatalog } from '../lib/validation';
import { sha256Hex } from '../lib/sha256';
import { parseFont } from '../lib/fontParser';

function fontFile(name: string, bytes: Uint8Array): File {
  return new File([bytes as unknown as BlobPart], name, { type: 'font/ttf' });
}

function textFile(name: string, text: string): File {
  return new File([text], name, { type: 'text/plain' });
}

describe('新版字体上传：自动识别与多字重归并', () => {
  it('拖入多个 TTF/OTF 时识别中英文名称、作者、版权、字重、样式、可变轴、SHA-256 与覆盖，并归并为同一家族', async () => {
    const regular = makeSfntFont({
      family: 'Reading Serif', chineseFamily: '阅读宋体', subfamily: 'Regular', weight: 400,
      copyright: 'Copyright 2026 Reading Author.', designer: 'Reading Designer', cjk: true,
    });
    const bold = makeSfntFont({
      family: 'Reading Serif', chineseFamily: '阅读宋体', subfamily: 'Bold', weight: 700, cjk: true,
    });
    const italicOtf = makeSfntFont({
      format: 'otf', family: 'Reading Serif', chineseFamily: '阅读宋体', subfamily: 'Italic', weight: 400, italic: true, cjk: true,
    });
    const res = await recognizeFiles([
      fontFile('ReadingSerif-Regular.ttf', regular),
      fontFile('ReadingSerif-Bold.ttf', bold),
      fontFile('ReadingSerif-Italic.otf', italicOtf),
    ], [textFile('OFL.txt', 'SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007\n\nCopyright 2026 Reading Author.\n')]);

    expect(res.errors).toEqual([]);
    expect(res.families).toHaveLength(1);
    const fam = res.families[0];
    expect(fam.family).toBe('Reading Serif');
    expect(fam.chineseFamily).toBe('阅读宋体');
    expect(fam.displayName).toBe('阅读宋体');
    expect(fam.author).toBe('Reading Designer');
    expect(fam.category).toBe('chinese');
    expect(fam.suggestedId).toBe('reading-serif');
    expect(fam.licenseName).toBe('OFL-1.1');
    expect(fam.redistributable).toBe(true);
    expect(fam.variants).toHaveLength(3);
    expect(fam.variants.map((v) => `${v.weight}/${v.style}/${v.format}`)).toEqual([
      '400/normal/ttf', '700/normal/ttf', '400/italic/otf',
    ]);
    expect(fam.variants[0].suggestedFilename).toBe('ReadingSerif-Regular.ttf');
    expect(fam.variants[0].sha256).toBe(await sha256Hex(regular));
    expect(fam.variants[0].size).toBe(regular.length);
    expect(fam.variants[0].copyright).toContain('Copyright 2026 Reading Author.');
    expect(fam.variants[0].cjkCodePoints).toBeGreaterThan(20000);
  });

  it('nameID 1 带字重后缀但 nameID 16 为同一排版家族名时，多个字重归并为同一家族', async () => {
    const regular = makeSfntFont({
      family: 'LXGW WenKai Mono', chineseFamily: '霞鹜文楷等宽', subfamily: 'Regular', weight: 400,
    });
    const light = makeSfntFont({
      family: 'LXGW WenKai Mono Light', typographicFamily: 'LXGW WenKai Mono',
      chineseFamily: '霞鹜文楷等宽', subfamily: 'Regular', weight: 300,
    });
    const medium = makeSfntFont({
      family: 'LXGW WenKai Mono Medium', typographicFamily: 'LXGW WenKai Mono',
      chineseFamily: '霞鹜文楷等宽', subfamily: 'Regular', weight: 500,
    });
    const res = await recognizeFiles([
      fontFile('LXGWWenKaiMono-Regular.ttf', regular),
      fontFile('LXGWWenKaiMono-Light.ttf', light),
      fontFile('LXGWWenKaiMono-Medium.ttf', medium),
    ]);
    expect(res.errors).toEqual([]);
    expect(res.families).toHaveLength(1);
    const fam = res.families[0];
    expect(fam.family).toBe('LXGW WenKai Mono');
    expect(fam.suggestedId).toBe('lxgw-wenkai-mono');
    expect(fam.category).toBe('mono');
    expect(fam.variants.map((v) => v.weight)).toEqual([400, 300, 500]);
    expect(fam.variants.map((v) => v.variantId)).toEqual(['regular', 'light', 'medium']);
  });

  it('识别可变字体轴，并在无明确授权时按个人私有使用记录、不自动允许公开分发', async () => {
    const bytes = makeSfntFont({
      family: 'Private Variable', subfamily: 'Regular', weight: 100, variable: true,
      axes: [{ tag: 'wght', min: 100, default: 100, max: 900 }],
      copyright: 'Copyright 2026 Private Person.',
    });
    const res = await recognizeFiles([fontFile('PrivateVariable.ttf', bytes)]);
    expect(res.errors).toEqual([]);
    const fam = res.families[0];
    expect(fam.variants[0].variable).toBe(true);
    expect(fam.variants[0].axes).toEqual([{ tag: 'wght', min: 100, default: 100, max: 900 }]);
    expect(fam.redistributable).toBe(false);
    expect(fam.licenseText).toContain('Copyright 2026 Private Person.');
    expect(fam.warnings.some((w) => w.includes('个人私有使用'))).toBe(true);
  });

  it('明确拒绝 TTC 并给出提示，不假装成功', async () => {
    const ttc = new Uint8Array(64);
    ttc.set([0x74, 0x74, 0x63, 0x66], 0);
    const res = await recognizeFiles([fontFile('Collection.ttc', ttc)]);
    expect(res.families).toEqual([]);
    expect(res.errors[0]).toMatch(/不支持 TrueType Collection/);
  });

  it('支持手动修改识别结果，并通过 ops 与完整校验生成自定义许可证的原子提交计划', async () => {
    const bytes = makeSfntFont({
      family: 'Manual Font', subfamily: 'Regular', weight: 400,
      copyright: 'Copyright 2026 Manual Author.',
    });
    const recognized = await recognizeFiles([fontFile('ManualFont.ttf', bytes)]);
    const fam = recognized.families[0];
    fam.suggestedId = 'manual-font';
    fam.displayName = '手动修订字体';
    fam.author = '手动作者';
    fam.licenseName = '个人私有使用 / 仅本机阅读';
    fam.licenseText = 'Copyright 2026 Manual Author. 仅供个人私有仓库追溯，禁止公开再分发。';
    fam.redistributable = false;
    const draft = buildAddFontDraft(fam);
    expect(draft.license.redistributable).toBe(false);
    expect(draft.preview.latin.length).toBeGreaterThan(0);

    const ctx = {
      manifest: loadRealManifest(),
      licensesIndex: loadRealLicensesIndex(),
      coverage: loadRealCoverageState(),
      now: new Date('2026-12-30T06:00:00Z'),
      readText: (p: string) => (p === 'CHANGELOG.md' ? '## [1.0.0] - 2026-12-29\n\n- history\n' : undefined),
    };
    const plan = withChangelog(await planAddFont(ctx, draft));
    const parsedFonts = new Map([[plan.manifest.fonts.at(-1)!.variants[0].file, parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)]]);
    const files = new VirtualRepo(buildRealBaseFiles(ctx.manifest, ctx.licensesIndex), plan.changes);
    const licenseFiles = new Map<string, { text: string; sha256: string }>();
    for (const font of plan.manifest.fonts) {
      const path = font.license.file;
      if (licenseFiles.has(path)) continue;
      const local = files.text(path);
      const bytes = local !== undefined ? new TextEncoder().encode(local) : readRepoBytes(path);
      licenseFiles.set(path, { text: new TextDecoder().decode(bytes), sha256: await sha256Hex(bytes) });
    }

    const result = await validateCatalog({
      manifest: plan.manifest,
      licensesIndex: plan.licensesIndex,
      schema: extendSchemaForPrivateLicenses(loadRealSchema()),
      files,
      parsedFonts,
      licenseFiles,
      readingProfile: ctx.coverage.profile,
      verification: plan.verification,
      sources: plan.sources,
    });
    expect(result.errors).toEqual([]);
    expect(plan.manifest.fonts.at(-1)!.license.name).toBe('个人私有使用 / 仅本机阅读');
    expect(plan.manifest.fonts.at(-1)!.license.redistributable).toBe(false);
  });

  it('预览文字按所有变体 cmap 交集生成，避免出现未覆盖字符', () => {
    const latinOnly = makeSfntFont({ family: 'Latin', cjk: false });
    const cjkFont = makeSfntFont({ family: 'CJK', cjk: true });
    const parsed1 = parseFont(latinOnly.buffer.slice(latinOnly.byteOffset, latinOnly.byteOffset + latinOnly.byteLength) as ArrayBuffer);
    const parsed2 = parseFont(cjkFont.buffer.slice(cjkFont.byteOffset, cjkFont.byteOffset + cjkFont.byteLength) as ArrayBuffer);
    const text = safePreviewText([{ cmap: parsed1.cmap }, { cmap: parsed2.cmap }], ['静读字体', 'Hello 123']);
    expect(text).toBe('Hello 123');
  });
});
