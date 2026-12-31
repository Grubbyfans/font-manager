# font-manager · 静读字体中心管理网站

本仓库只包含字体管理网站代码（React + TypeScript + Vite）。字体文件、Manifest、许可证与 coverage 元数据均保存在 [`Grubbyfans/fronts`](https://github.com/Grubbyfans/fronts)，本仓库不含任何字体二进制文件或 PAT。

## 本地运行

需要 Node.js `^20.19.0 || >=22.12.0`（Vite 7 的最低要求，项目已提供 `.nvmrc`）。使用 nvm 时先执行 `nvm use`。

```bash
nvm use          # 使用 .nvmrc 指定的 Node 22
npm install
npm run dev
```

访问 `http://127.0.0.1:5173`。站点所有页面（含字体列表、详情与在线预览）均需管理员登录：进入根地址后未登录会跳转 `/admin/login`，登录成功进入管理后台 `/admin`；在线预览位于管理后台 `/admin/preview`。开发服务器仅绑定 `127.0.0.1`，不监听 `0.0.0.0`，不部署 GitHub Pages、Cloudflare 或额外服务器。

```bash
npm run typecheck
npm test
npm run build
```

## 仓库访问架构

| 用途 | 仓库 |
| --- | --- |
| 网站代码 | `Grubbyfans/font-manager` |
| 字体资源 / Manifest / 许可证 / coverage | `Grubbyfans/fronts`（预期 Private） |

网站启动后通过带授权的 GitHub API 读取 `fronts`：`manifest.json`、`manifest.schema.json`、`licenses/licenses.json`、许可证原文、字体文件、提交状态；写入通过 Git Database API（Blob → Tree → Commit → Update Ref）在单个 Commit 中原子完成，HEAD 变化时中止。

不再使用未经认证的 `raw.githubusercontent.com` 读取私有资源。manifest 中的 `rawBaseUrl` 与 `variant.url` 字段仅为兼容既有数据结构保留，运行时不请求这些地址。

## Fine-grained PAT 配置

1. 打开 [GitHub Fine-grained PAT 创建页](https://github.com/settings/personal-access-tokens/new)。
2. Repository access：**Only select repositories → `Grubbyfans/fronts`**。
3. Repository permissions：**Contents: Read and write**、**Metadata: Read-only**；不授予其他权限。
4. 在网站 `/admin/login` 页面输入令牌。

令牌保存在内存与 `localStorage` 中，刷新页面或重启浏览器会自动恢复会话并重新向 GitHub 校验身份与写入权限；会话不设本地自动过期，仅在主动退出登录或 GitHub 返回 401（令牌过期/被撤销）时清除。不写入 Cookie、IndexedDB、日志、URL 或构建产物，也不发往 GitHub 以外的域名。

## 可见性安全检查

`fronts` 预期为 **Private**。网站检测到 `private !== true` 时会在管理后台显示醒目的安全提示，并禁止上传字体和一切写入操作。仓库私有化需要在 GitHub 网页端手动完成，本网站不会擅自修改仓库可见性。

## 字体上传流程

拖入字体文件 → 自动识别元数据 → 编辑信息 → 确认保存。支持 TTF / OTF 多文件与多字重归并；TTC 明确提示不支持。许可证按个人私有仓库场景处理：自动读取字体内部版权/许可证信息与随附 LICENSE/OFL 文本，允许手动选择或上传许可证原文，不强制 OFL，也不把无授权信息自动判定为可公开分发。

## Android 兼容说明

若 `fronts` 私有化，未携带授权的 Android 客户端无法再使用公开 Raw URL 下载字体。详见最终迁移报告；本仓库不修改 Android 客户端下载逻辑，也不将 PAT 写入客户端。
