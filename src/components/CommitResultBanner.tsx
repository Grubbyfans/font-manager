import { REPO_URL } from '../config';
import type { ExecuteResult } from '../lib/pipeline';

/** 提交成功后的反馈：Commit SHA、文件数量、Manifest 版本，以及 Actions 的真实状态说明。 */
export function CommitResultBanner({ result }: { result: ExecuteResult }) {
  const { commit, validation } = result;
  return (
    <div className="ok-banner" style={{ marginBottom: 16 }}>
      <div style={{ fontWeight: 700, marginBottom: 4 }}>提交成功，已原子写入仓库</div>
      <div className="kv-list" style={{ fontSize: 13 }}>
        <div className="row">
          <span className="k">Commit SHA</span>
          <span className="v">
            <a href={commit.htmlUrl} target="_blank" rel="noreferrer noopener"><code>{commit.commitSha}</code></a>
          </span>
        </div>
        <div className="row">
          <span className="k">修改文件数量</span>
          <span className="v">
            {commit.filesChanged} 个（新增 {commit.filesAdded} · 更新 {commit.filesUpdated} · 删除 {commit.filesDeleted}）
          </span>
        </div>
        <div className="row">
          <span className="k">提交前校验</span>
          <span className="v">通过（{validation.stats.families} 个字体家族 / {validation.stats.files} 个文件）</span>
        </div>
        <div className="row">
          <span className="k">GitHub Actions 校验</span>
          <span className="v">
            提交已推送，Actions 可能仍在运行 ——{' '}
            <a href={`${REPO_URL}/actions`} target="_blank" rel="noreferrer noopener">请在 GitHub 查看真实运行状态 ↗</a>
            （当前 Fine-grained PAT 仅授予 Contents 与 Metadata 权限，未授予 Actions 读取权限；后台不会把未完成显示为已通过）
          </span>
        </div>
      </div>
    </div>
  );
}
