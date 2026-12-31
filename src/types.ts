export type Category = 'chinese' | 'english' | 'mono';
export type FontFormat = 'ttf' | 'otf';
export type FontStyle = 'normal' | 'italic';
/** 兼容既有 OFL/IPA 条目，同时允许个人私有字体仓库记录自定义许可证。 */
export type LicenseName = 'OFL-1.1' | 'IPA-1.0' | (string & {});

export type CoverageGroupKey =
  | 'latin'
  | 'latinExtended'
  | 'englishPunctuation'
  | 'chineseSimplified'
  | 'chineseTraditional'
  | 'chinesePunctuation'
  | 'cjk';

export const COVERAGE_GROUPS: CoverageGroupKey[] = [
  'latin',
  'latinExtended',
  'englishPunctuation',
  'chineseSimplified',
  'chineseTraditional',
  'chinesePunctuation',
  'cjk',
];

/** 覆盖分组的中文标签（与 reading-v1 基准一一对应）。 */
export const COVERAGE_LABELS: Record<CoverageGroupKey, string> = {
  latin: '拉丁基础',
  latinExtended: '拉丁扩展',
  englishPunctuation: '英文标点',
  chineseSimplified: '简体常用字',
  chineseTraditional: '繁体常用字',
  chinesePunctuation: '中文标点',
  cjk: 'CJK 基本区',
};

export const COVERAGE_HINTS: Record<CoverageGroupKey, string> = {
  latin: 'U+0020–007E 基础拉丁字母、数字与符号',
  latinExtended: '带附加符号的拉丁扩展字母（398 个）',
  englishPunctuation: '英文排版常用标点（7 个）',
  chineseSimplified: 'GB2312 一级汉字 3755 个',
  chineseTraditional: 'Big5 一级汉字 5401 个',
  chinesePunctuation: '中文排版常用标点（26 个）',
  cjk: 'U+4E00–9FFF 全部 20992 个 CJK 统一表意文字',
};

export interface Coverage {
  profile: string;
  latin: boolean;
  latinExtended: boolean;
  englishPunctuation: boolean;
  chineseSimplified: boolean;
  chineseTraditional: boolean;
  chinesePunctuation: boolean;
  cjk: boolean;
}

export interface ReadingProfile {
  profile: string;
  groups: Record<CoverageGroupKey, string>;
  description?: string;
}

export interface CoverageSourceDocument {
  url: string;
  sha256: string;
}

export interface CoverageSourceFont {
  id: string;
  officialSource: string;
  documents: CoverageSourceDocument[];
  review: string;
}

export interface CoverageSources {
  profile: string;
  checkedAt: string;
  fonts: CoverageSourceFont[];
}

export interface VariantCoverageReport {
  id: string;
  sha256: string;
  coverage: Coverage;
  cjkUnifiedCount: number;
  missing: Partial<Record<CoverageGroupKey, string>>;
}

export interface FamilyCoverageReport {
  id: string;
  category: Category;
  coverage: Coverage;
  variants: VariantCoverageReport[];
}

export interface CoverageVerification {
  profile: string;
  catalogVersion: number;
  fonts: FamilyCoverageReport[];
}

export interface Axis {
  tag: string;
  min: number;
  default: number;
  max: number;
}

export interface Variant {
  id: string;
  weight: number;
  style: FontStyle;
  format: FontFormat;
  file: string;
  url: string;
  size: number;
  sha256: string;
  variable: boolean;
  defaultWeight?: number;
  axes?: Axis[];
  coverage: Coverage;
}

export interface FontLicense {
  name: LicenseName;
  url: string;
  file: string;
  /** 私有仓库中仅个人使用的字体可为 false；未明确授权时不得标记为允许公开分发 */
  redistributable: boolean;
  evidence: string;
}

export interface FontPreview {
  latin: string;
  chinese?: string;
}

export interface FontEntry {
  id: string;
  family: string;
  displayName: string;
  category: Category;
  description: string;
  author: string;
  sourceUrl: string;
  originalDownloadUrl: string;
  license: FontLicense;
  preview: FontPreview;
  variants: Variant[];
  coverage: Coverage;
  /** 为 true 时手机端（koreaderAndroid）不展示该字体；缺省视为启用。 */
  disabled?: boolean;
}

export interface Manifest {
  schemaVersion: 1;
  catalogVersion: number;
  updatedAt: string;
  repository: string;
  rawBaseUrl: string;
  fonts: FontEntry[];
}

export interface LicenseDefinition {
  name: string;
  url: string;
  redistributable: boolean;
  osiApproved: boolean;
  note?: string;
}

export interface LicenseIndexEntry {
  font: string;
  license: LicenseName;
  file: string;
  copyrightNotice: string;
  sha256: string;
}

export interface LicensesIndex {
  schemaVersion: number;
  updatedAt: string;
  licenseDefinitions: Record<string, LicenseDefinition>;
  fonts: Record<string, LicenseIndexEntry>;
}

export const CATEGORIES: Category[] = ['chinese', 'english', 'mono'];

export const CATEGORY_LABELS: Record<Category, string> = {
  chinese: '中文',
  english: '英文',
  mono: '等宽',
};

export const CATEGORY_DESCRIPTIONS: Record<Category, string> = {
  chinese: '简体中文正文、文学与屏幕阅读字体',
  english: '长篇小说、文学作品与 EPUB 正文西文字体',
  mono: '代码、技术文档与特殊排版等宽字体',
};

export const WEIGHT_NAMES: Record<number, string> = {
  100: 'Thin',
  200: 'ExtraLight',
  300: 'Light',
  400: 'Regular',
  500: 'Medium',
  600: 'SemiBold',
  700: 'Bold',
  800: 'ExtraBold',
  900: 'Black',
};

export const LICENSE_DIRS: Record<string, string> = {
  'OFL-1.1': 'OFL',
  'IPA-1.0': 'IPA',
};

/** 非 OFL/IPA 的许可证文本统一保存在 licenses/CUSTOM/ 下。 */
export const CUSTOM_LICENSE_DIR = 'CUSTOM';

export function isKnownLicense(name: string): name is 'OFL-1.1' | 'IPA-1.0' {
  return name === 'OFL-1.1' || name === 'IPA-1.0';
}

export const LICENSE_FILE_SUFFIX: Record<LicenseName, string> = {
  'OFL-1.1': 'OFL.txt',
  'IPA-1.0': 'IPA.md',
};

export const LICENSE_URLS: Record<LicenseName, string> = {
  'OFL-1.1': 'https://openfontlicense.org/open-font-license-official-text/',
  'IPA-1.0': 'https://opensource.org/license/ipa',
};

export const LICENSE_MARKERS: Record<LicenseName, string[]> = {
  'OFL-1.1': ['SIL OPEN FONT LICENSE', 'Version 1.1'],
  'IPA-1.0': ['IPA Font License Agreement v1.0'],
};

export const PROTECTED_ROOT_FILES = [
  'README.md',
  'manifest.schema.json',
  'requirements.txt',
  '.gitignore',
  '.gitattributes',
];
