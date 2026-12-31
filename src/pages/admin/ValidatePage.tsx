import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { errorMessage } from '../../lib/adminState';
import { readBaseTree, validateCurrentRepo } from '../../lib/pipeline';
import type { ValidationResult } from '../../lib/validation';
import { AuthExpiredError } from '../../lib/github/api';
import { formatBytes } from '../../lib/format';
import { loadLicensesIndex, loadManifest, loadSchema } from '../../lib/manifest';

const STATUS_ICON: Record<string, string> = { pass: '✓', fail: '!', skipped: '–' };

export function ValidatePage() {
  const auth = useAuth();
  const [result, setResult] = useState<ValidationResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [deep, setDeep] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; label: string } | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);

  const run = useCallback(
    async (deepMode: boolean) => {
      setLoading(true);
      setError(null);
      setResult(null);
      setProgress(null);
      try {
        const [manifest, licensesIndex, schema, tree] = await Promise.all([
          loadManifest(),
          loadLicensesIndex(),
          loadSchema(),
          readBaseTree(),
        ]);
        const res = await validateCurrentRepo({
          manifest,
          licensesIndex,
          schema,
          baseFiles: tree.files,
          deep: deepMode,
          onProgress: (done, total, label) => setProgress({ done, total, label }),
        });
        setResult(res);
        setCheckedAt(new Date().toLocaleString('zh-CN', { hour12: false }));
      } catch (e) {
        if (e instanceof AuthExpiredError) {
          auth.handleAuthExpired();
        } else {
          setError(errorMessage(e));
        }
      } finally {
        setLoading(false);
        setProgress(null);
      }
    },
    [auth],
  );

  useEffect(() => {
    void run(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startDeep = () => {
    const ok = window.confirm(
      '深度校验会依次下载仓库中的全部字体文件（约 270 MB）来计算真实 SHA-256 并解析字体内部元数据，耗时取决于网络。是否继续？',
    );
    if (!ok) return;
    setDeep(true);
    void run(true);
  };

  return (
    <>
      <div className="panel">
        <div className="panel-title">
          <span>资源校验</span>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-sm" onClick={() => void run(false)} disabled={loading}>快速校验</button>
            <button type="button" className="btn btn-sm btn-primary" onClick={startDeep} disabled={loading}>深度校验（下载全部字体）</button>
          </div>
        </div>
        <p className="field-hint" style={{ marginTop: 0 }}>
          校验规则与仓库中的 <code>scripts/validate_catalog.py</code> 对齐：JSON Schema、字体 ID / 变体 ID 唯一性、路径与分类一致性、
          下载地址、重复文件、文件存在性与大小、许可证原文与 licenses.json 索引、未登记文件 / 目录。
          {deep
            ? ' 当前为深度校验：额外下载全部字体文件，校验 SHA-256、字体内部元数据（OS/2 字重、斜体标记、fvar 可变轴）与预览文字字符覆盖。'
            : ' 快速校验不下载字体文件，因此「SHA-256 / 字体内部元数据 / 字符覆盖」会标记为跳过；需要时请运行深度校验。'}
        </p>
        {checkedAt && <div className="field-hint">最近一次校验：{checkedAt}（{deep ? '深度' : '快速'}）</div>}
      </div>

      {loading && (
        <div className="info-banner" style={{ marginTop: 14 }}>
          <span className="spinner" />
          {progress
            ? `正在下载并校验字体文件 ${progress.done}/${progress.total}：${progress.label}`
            : '正在读取 manifest、Schema、licenses.json 与仓库文件树…'}
        </div>
      )}
      {error && <div className="error-banner" style={{ marginTop: 14 }}>{error}</div>}

      {result && (
        <>
          <div className="stat-grid" style={{ marginTop: 14 }}>
            <div className="stat-card">
              <div className="label">校验结论</div>
              <div className="value" style={{ color: result.ok ? 'var(--ok)' : 'var(--danger)' }}>{result.ok ? '全部通过' : '存在错误'}</div>
              <div className="sub">{result.errors.length} 个错误 · {result.warnings.length} 个警告</div>
            </div>
            <div className="stat-card">
              <div className="label">字体家族 / 文件</div>
              <div className="value">{result.stats.families} / {result.stats.files}</div>
              <div className="sub">其中可变字体文件 {result.stats.variableFiles} 个</div>
            </div>
            <div className="stat-card">
              <div className="label">字体总体积</div>
              <div className="value">{formatBytes(result.stats.totalBytes)}</div>
              <div className="sub">{result.stats.totalBytes} 字节</div>
            </div>
            <div className="stat-card">
              <div className="label">许可证引用</div>
              <div className="value">{result.stats.licenseFiles}</div>
              <div className="sub">中 {result.stats.categoryCounts.chinese} · 英 {result.stats.categoryCounts.english} · 等宽 {result.stats.categoryCounts.mono}</div>
            </div>
          </div>

          <section className="panel" style={{ marginTop: 14 }}>
            <div className="panel-title">校验项</div>
            <div className="check-list">
              {result.checks.map((c) => (
                <div key={c.id} className={`check-item ${c.status}`}>
                  <span className="status">{STATUS_ICON[c.status]}</span>
                  <div>
                    <div className="check-label">{c.label}</div>
                    <div className="check-detail">{c.detail}</div>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {result.errors.length > 0 && (
            <section className="panel">
              <div className="panel-title" style={{ color: 'var(--danger)' }}>错误（{result.errors.length}）</div>
              <ul className="issue-list" style={{ color: '#8a1c13' }}>
                {result.errors.map((e, i) => <li key={`${e.code}-${i}`}><code>{e.code}</code> {e.message}</li>)}
              </ul>
            </section>
          )}
          {result.warnings.length > 0 && (
            <section className="panel">
              <div className="panel-title" style={{ color: 'var(--warn)' }}>警告（{result.warnings.length}）</div>
              <ul className="issue-list" style={{ color: '#7a4710' }}>
                {result.warnings.map((w, i) => <li key={`${w.code}-${i}`}><code>{w.code}</code> {w.message}</li>)}
              </ul>
            </section>
          )}
        </>
      )}
    </>
  );
}
