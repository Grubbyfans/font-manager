import { useState, type ReactNode } from 'react';
import { readRepoFileBytes } from '../lib/github/content';
import { errorMessage } from '../lib/adminState';

interface DownloadProps {
  path: string;
  filename?: string;
  className?: string;
  children: ReactNode;
  title?: string;
}

/** 通过带授权的 GitHub API 读取私有仓库文件并触发本地下载，不依赖匿名 Raw URL。 */
export function RepoFileDownload({ path, filename, className, children, title }: DownloadProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const download = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    let url: string | null = null;
    try {
      const bytes = await readRepoFileBytes(path);
      url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart]));
      const a = document.createElement('a');
      a.href = url;
      a.download = filename ?? path.split('/').pop() ?? 'download';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      if (url) URL.revokeObjectURL(url);
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" className={className} onClick={() => void download()} disabled={busy} title={title}>
        {busy ? '正在读取…' : children}
      </button>
      {error && <div className="error-banner" style={{ marginTop: 8 }} role="alert">{error}</div>}
    </>
  );
}

/** 读取并展示许可证原文（带授权）。 */
export function LicenseTextViewer({ path }: { path: string }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setBusy(true);
    setError(null);
    try {
      const bytes = await readRepoFileBytes(path);
      setText(new TextDecoder().decode(bytes));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ marginTop: 10 }}>
      <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={busy}>
        {busy ? '正在读取许可证原文…' : text ? '收起许可证原文' : '查看许可证原文'}
      </button>
      {error && <div className="error-banner" style={{ marginTop: 8 }}>{error}</div>}
      {text && (
        <pre
          style={{
            marginTop: 10,
            maxHeight: 260,
            overflow: 'auto',
            padding: 12,
            border: '1px solid var(--line)',
            borderRadius: 8,
            background: 'var(--paper-2)',
            whiteSpace: 'pre-wrap',
            fontSize: 12.5,
          }}
        >
          {text}
        </pre>
      )}
    </div>
  );
}
