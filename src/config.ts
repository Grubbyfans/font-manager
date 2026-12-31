// 全站公开配置。只允许出现公开信息（仓库名、分支、本地地址）。
// 任何私密凭据（PAT、Token、Client Secret、私钥）都不得写入前端工程或构建产物；
// 管理员 Fine-grained PAT 只能在登录页运行时输入，保存在 localStorage 与内存中，关闭浏览器后仍保持登录。

/** 网站代码仓库（静态代码，不含字体文件） */
export const APP_REPO_OWNER = 'Grubbyfans';
export const APP_REPO_NAME = 'font-manager';
export const APP_REPO_FULL_NAME = `${APP_REPO_OWNER}/${APP_REPO_NAME}`;
export const APP_REPO_URL = `https://github.com/${APP_REPO_FULL_NAME}`;

/** 字体资源仓库（字体文件、Manifest、许可证、coverage 元数据） */
export const REPO_OWNER = 'Grubbyfans';
export const REPO_NAME = 'fronts';
export const REPO_FULL_NAME = `${REPO_OWNER}/${REPO_NAME}`;
export const REPO_URL = `https://github.com/${REPO_FULL_NAME}`;
export const BRANCH = 'main';

/** 字体资源仓库预期为 Private；检测到 Public 时阻止一切写入并显示安全警告。 */
export const EXPECTED_PRIVATE_REPO = true;

/** 仅通过 GitHub API 读取私有资源；不再使用未经认证的 raw.githubusercontent.com。 */
export const GITHUB_API = 'https://api.github.com';
/** 仅用于 manifest 中历史 rawBaseUrl / variant.url 字段的数据结构兼容，不作为运行时下载地址。 */
export const RAW_BASE = `https://raw.githubusercontent.com/${REPO_FULL_NAME}/${BRANCH}/`;

/** 唯一允许进入管理后台的真实 GitHub 登录名（严格相等比较）。 */
export const ADMIN_LOGIN = 'Grubbyfans';

/** Fine-grained PAT 的格式前缀（仅做格式检查，真实身份与权限必须通过 GitHub API 校验）。 */
export const PAT_PREFIX = 'github_pat_';

/**
 * 浏览器本地管理会话上限（8 小时）。刷新页面或重新打开浏览器会从 localStorage 恢复会话并重新校验；
 * 仅在主动退出、GitHub 返回 401 或到期后清除本地令牌，不代表 GitHub 上的 Fine-grained PAT 已失效或被撤销。
 */
export const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

/**
 * GitHub 官方 Fine-grained PAT 创建页预填链接：
 * 仅选择 Grubbyfans/fronts，Contents: Read and write，默认 30 天有效期。
 * 不包含任何凭据，管理员仍需在 GitHub 页面自行确认并生成令牌。
 */
export const PAT_CREATE_URL =
  'https://github.com/settings/personal-access-tokens/new' +
  `?name=${encodeURIComponent('fronts-admin')}` +
  `&description=${encodeURIComponent('静读字体中心管理后台（仅 Grubbyfans/fronts 仓库）')}` +
  `&target_name=${encodeURIComponent(REPO_OWNER)}` +
  '&expires_in=30' +
  '&contents=write';

/** 单文件应用级安全阈值（MiB），可通过 VITE_MAX_UPLOAD_MB 调整。 */
export const MAX_UPLOAD_MB = Number(import.meta.env.VITE_MAX_UPLOAD_MB ?? 50) || 50;
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;

/** GitHub Git Blob API 单文件硬限制（100 MB），超过会被 API 拒绝。 */
export const GITHUB_BLOB_HARD_LIMIT = 100 * 1024 * 1024;

/** 本地访问地址 */
export const LOCAL_APP_URL = 'http://127.0.0.1:5173';
