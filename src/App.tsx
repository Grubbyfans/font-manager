import { lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { CatalogProvider } from './context/CatalogContext';
import { AuthProvider } from './context/AuthContext';
import { SiteLayout } from './components/SiteLayout';
import { HomePage } from './pages/Home';
import { FontListPage } from './pages/FontList';
import { FontDetailPage } from './pages/FontDetail';
import { PreviewPage } from './pages/Preview';
import { NotFoundPage } from './pages/NotFound';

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

export function App() {
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '')}>
      <AuthProvider>
        <CatalogProvider>
          <Suspense fallback={<PageFallback />}>
            <Routes>
              <Route element={<SiteLayout />}>
                <Route path="/" element={<HomePage />} />
                <Route path="/fonts" element={<FontListPage />} />
                <Route path="/fonts/:id" element={<FontDetailPage />} />
                <Route path="/preview" element={<PreviewPage />} />
                <Route path="/preview/:id" element={<PreviewPage />} />
                <Route path="*" element={<NotFoundPage />} />
              </Route>

              <Route path="/admin/login" element={<AdminLoginPage />} />
              <Route path="/admin" element={<AdminLayout />}>
                <Route index element={<AdminDashboard />} />
                <Route path="fonts" element={<FontManagePage />} />
                <Route path="fonts/:id/edit" element={<FontEditPage />} />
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
