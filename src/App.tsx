import { lazy, Suspense, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useParams } from 'react-router-dom';
import { CatalogProvider } from './context/CatalogContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { SiteLayout } from './components/SiteLayout';
import { FontListPage } from './pages/FontList';
import { FontDetailPage } from './pages/FontDetail';
import { PreviewPage } from './pages/Preview';
import { NotFoundPage } from './pages/NotFound';
import { ADMIN_LOGIN } from './config';

// 管理后台（含 Schema 校验器等较重依赖）按需加载，字体中心首屏不加载管理端代码。
const AdminLoginPage = lazy(() => import('./pages/admin/AdminLogin').then((m) => ({ default: m.AdminLoginPage })));
const AdminLayout = lazy(() => import('./pages/admin/AdminLayout').then((m) => ({ default: m.AdminLayout })));
const AdminDashboard = lazy(() => import('./pages/admin/Dashboard').then((m) => ({ default: m.AdminDashboard })));
const FontManagePage = lazy(() => import('./pages/admin/FontManage').then((m) => ({ default: m.FontManagePage })));
const FontEditPage = lazy(() => import('./pages/admin/FontEdit').then((m) => ({ default: m.FontEditPage })));
const UploadFontsPage = lazy(() => import('./pages/admin/UploadFonts').then((m) => ({ default: m.UploadFontsPage })));
const ValidatePage = lazy(() => import('./pages/admin/ValidatePage').then((m) => ({ default: m.ValidatePage })));
const RepoPage = lazy(() => import('./pages/admin/RepoPage').then((m) => ({ default: m.RepoPage })));

function PageFallback() {
  return (
    <div className="loading-block">
      <span className="spinner" />正在加载…
    </div>
  );
}

/** 未登录时统一跳转登录页；校验通过后才渲染受保护页面。 */
function RequireAuth({ children }: { children: ReactNode }) {
  const auth = useAuth();
  if (auth.status === 'verifying') {
    return (
      <div className="loading-block">
        <span className="spinner" />正在恢复登录会话并校验授权…
      </div>
    );
  }
  // 仅用于界面路由控制；真正的读写权限由 GitHub 服务端校验令牌决定。
  if (auth.status !== 'authenticated' || !auth.identity || auth.identity.login !== ADMIN_LOGIN) {
    return <Navigate to="/admin/login" replace />;
  }
  return <>{children}</>;
}

/** 旧的公开预览地址兼容重定向到后台管理中的在线预览页。 */
function LegacyPreviewRedirect() {
  const { id } = useParams();
  return <Navigate to={id ? `/admin/preview/${id}` : '/admin/preview'} replace />;
}

export function App() {
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '')}>
      <AuthProvider>
        <CatalogProvider>
          <Suspense fallback={<PageFallback />}>
            <Routes>
              {/* 进入服务地址先经过后台管理：未登录跳登录页，登录成功进入管理页面 */}
              <Route path="/" element={<Navigate to="/admin" replace />} />

              <Route
                element={
                  <RequireAuth>
                    <SiteLayout />
                  </RequireAuth>
                }
              >
                <Route path="/fonts" element={<FontListPage />} />
                <Route path="/fonts/:id" element={<FontDetailPage />} />
                <Route path="/preview" element={<LegacyPreviewRedirect />} />
                <Route path="/preview/:id" element={<LegacyPreviewRedirect />} />
                <Route path="*" element={<NotFoundPage />} />
              </Route>

              <Route path="/admin/login" element={<AdminLoginPage />} />
              <Route path="/admin" element={<AdminLayout />}>
                <Route index element={<AdminDashboard />} />
                <Route path="fonts" element={<FontManagePage />} />
                <Route path="fonts/:id/edit" element={<FontEditPage />} />
                <Route path="preview" element={<PreviewPage />} />
                <Route path="preview/:id" element={<PreviewPage />} />
                <Route path="upload" element={<UploadFontsPage />} />
                <Route path="validate" element={<ValidatePage />} />
                <Route path="repo" element={<RepoPage />} />
              </Route>
            </Routes>
          </Suspense>
        </CatalogProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
