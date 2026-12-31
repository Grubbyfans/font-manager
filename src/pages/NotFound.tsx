import { Link } from 'react-router-dom';

export function NotFoundPage() {
  return (
    <div className="container" style={{ paddingTop: 48 }}>
      <div className="empty-state">
        <strong>页面不存在</strong>
        <div>你访问的地址可能已失效，或字体已被移除。</div>
        <div style={{ marginTop: 16, display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
          <Link to="/" className="btn btn-primary">返回首页</Link>
          <Link to="/fonts" className="btn">浏览全部字体</Link>
        </div>
      </div>
    </div>
  );
}
