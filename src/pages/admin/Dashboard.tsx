import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useCatalog } from '../../context/CatalogContext';
import { useAuth } from '../../context/AuthContext';
import { AuthExpiredError, listCommits, type CommitListItem } from '../../lib/github/api';
import { formatBytes, formatDate } from '../../lib/format';
import { errorMessage } from '../../lib/adminState';
import { coverageCounts } from '../../lib/coverage';
import { COVERAGE_GROUPS, COVERAGE_LABELS } from '../../types';

export function AdminDashboard() {
  const { manifest, stats, refresh } = useCatalog();
  const auth = useAuth();
  const [commits, setCommits] = useState<CommitListItem[] | null>(null);
  const [commitError, setCommitError] = useState<string | null>(null);

  const loadCommits = useCallback(async () => {
    try {
      const list = await listCommits(5);
      setCommits(list);
      setCommitError(null);
    } catch (e) {
      if (e instanceof AuthExpiredError) {
        auth.handleAuthExpired();
        return;
      }
      setCommitError(errorMessage(e));
    }
  }, [auth]);

  useEffect(() => {
    void loadCommits();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const reload = () => {
    void refresh();
    void loadCommits();
  };

  return (
    <>
      {stats && manifest ? (
        <>
          <div className="stat-grid">
            <div className="stat-card">
              <div className="label">字体家族</div>
              <div className="value">{stats.familyCount}</div>
              <div className="sub">目录版本 v{stats.catalogVersion}</div>
            </div>
            <div className="stat-card">
              <div className="label">字体文件</div>
              <div className="value">{stats.fileCount}</div>
              <div className="sub">其中可变字体 {stats.variableCount} 个</div>
            </div>
            <div className="stat-card">
              <div className="label">仓库字体总体积</div>
              <div className="value">{formatBytes(stats.totalBytes)}</div>
              <div className="sub">中文字体占 {formatBytes(stats.categoryBytes.chinese)}</div>
            </div>
            <div className="stat-card">
              <div className="label">最近更新时间</div>
              <div className="value" style={{ fontSize: 20, lineHeight: 1.5 }}>{formatDate(stats.lastUpdated)}</div>
              <div className="sub">UTC 时间：{stats.lastUpdated}</div>
            </div>
          </div>

          <div className="stat-grid" style={{ marginTop: 14 }}>
            <div className="stat-card">
              <div className="label">中文字体</div>
              <div className="value">{stats.categoryCounts.chinese}</div>
              <div className="sub">{formatBytes(stats.categoryBytes.chinese)}</div>
            </div>
            <div className="stat-card">
              <div className="label">英文字体</div>
              <div className="value">{stats.categoryCounts.english}</div>
              <div className="sub">{formatBytes(stats.categoryBytes.english)}</div>
            </div>
            <div className="stat-card">
              <div className="label">等宽字体</div>
              <div className="value">{stats.categoryCounts.mono}</div>
              <div className="sub">{formatBytes(stats.categoryBytes.mono)}</div>
            </div>
            <div className="stat-card">
              <div className="label">许可证分布</div>
              <div className="value" style={{ fontSize: 20, lineHeight: 1.5 }}>
                {Object.entries(stats.licenseCounts).map(([name, count]) => `${name} × ${count}`).join(' · ')}
              </div>
              <div className="sub">全部为允许再分发的开源许可证</div>
            </div>
          </div>

          <section className="panel" style={{ marginTop: 14 }}>
            <div className="panel-title"><span>语言覆盖能力分布（家族 coverage）</span></div>
            <div className="stat-grid">
              {COVERAGE_GROUPS.map((key) => (
                <div className="stat-card" key={key}>
                  <div className="label">{COVERAGE_LABELS[key]}</div>
                  <div className="value">{coverageCounts(manifest, key)}</div>
                  <div className="sub">共 {manifest.fonts.length} 个家族</div>
                </div>
              ))}
            </div>
          </section>

          <div className="admin-grid-2">
            <section className="panel">
              <div className="panel-title">
                <span>主要操作</span>
                <button type="button" className="btn btn-sm btn-ghost" onClick={reload}>刷新数据</button>
              </div>
              <div className="action-grid">
                <Link to="/admin/upload" className="action-tile">
                  <strong>上传字体 ＋</strong>
                  <span>六步向导：信息、文件、变体、授权、预览、提交</span>
                </Link>
                <Link to="/admin/fonts" className="action-tile">
                  <strong>管理字体</strong>
                  <span>编辑信息、替换文件、增删字重、删除家族</span>
                </Link>
                <Link to="/admin/validate" className="action-tile">
                  <strong>校验资源</strong>
                  <span>在浏览器内复现 validate_catalog.py 的全部规则</span>
                </Link>
                <Link to="/admin/repo" className="action-tile">
                  <strong>仓库状态</strong>
                  <span>分支 HEAD、提交记录、权限范围与操作日志</span>
                </Link>
              </div>
              <div className="info-banner" style={{ marginTop: 16 }}>
                当前登录账号 <b>{auth.identity?.login}</b>。Fine-grained PAT 保存在 localStorage 中，刷新或重启浏览器自动恢复并重新校验，仅在主动退出、授权失效或到期后清除；
                本地会话上限 8 小时，到期只清除本地会话令牌，不代表 GitHub 上的 PAT 失效。
                所有写入都通过 GitHub Git Database API 以单个 Commit 原子提交。
              </div>
            </section>

            <section className="panel">
              <div className="panel-title">
                <span>最近提交记录</span>
                <a href={`https://github.com/Grubbyfans/fronts/commits/main`} target="_blank" rel="noreferrer noopener" style={{ fontSize: 13, fontWeight: 400 }}>
                  查看全部 ↗
                </a>
              </div>
              {commitError && <div className="error-banner">{commitError}</div>}
              {!commits && !commitError && (
                <div className="loading-block" style={{ padding: '20px 0' }}><span className="spinner" />正在读取提交记录…</div>
              )}
              {commits && commits.length === 0 && <div className="empty-state">暂无提交记录</div>}
              {commits && commits.length > 0 && (
                <ul className="commit-list">
                  {commits.map((c) => (
                    <li key={c.sha}>
                      <div className="msg">{c.commit.message.split('\n')[0]}</div>
                      <div className="meta">
                        <a href={c.html_url} target="_blank" rel="noreferrer noopener"><code>{c.sha.slice(0, 7)}</code></a>
                        <span>{c.commit.author.name}</span>
                        <span>{formatDate(c.commit.author.date)}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>
      ) : (
        <div className="loading-block"><span className="spinner" />正在加载字体目录…</div>
      )}
    </>
  );
}
