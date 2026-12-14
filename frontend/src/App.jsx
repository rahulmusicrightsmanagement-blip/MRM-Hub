import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useEffect } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ToastProvider, useToast } from './context/ToastContext';
import { PicklistProvider } from './context/PicklistContext';
import { DataCacheProvider, useDataCache } from './context/DataCacheContext';
import Layout from './components/Layout';
import Dashboard from './pages/Dashboard';
import SalesPipeline from './pages/SalesPipeline';
import LeadDetail from './pages/LeadDetail';
import Onboarding from './pages/Onboarding';
import OnboardingDetail from './pages/OnboardingDetail';
import SocietyReg from './pages/SocietyReg';
import Royalty from './pages/Royalty';
import Members from './pages/Members';
import MemberProfile from './pages/MemberProfile';
import Tracker from './pages/Tracker';
import Analytics from './pages/Analytics';
import Login from './pages/Login';
import SpocManagement from './pages/SpocManagement';
import PicklistManager from './pages/PicklistManager';
import ClientChat from './pages/ClientChat';
import Activity from './pages/Activity';
import { trackActivity } from './utils/activity';

/* Records each page someone opens in the activity log. Path only, not the
   query string: filters live in the URL, and a filter click is not a visit.
   The Activity page itself is left out, or reading the log would fill it. */
const PageViewTracker = () => {
  const { pathname } = useLocation();
  useEffect(() => {
    if (pathname.startsWith('/activity')) return;
    trackActivity({ path: pathname });
  }, [pathname]);
  return null;
};

const ProtectedRoutes = () => {
  const { user, loading, isFullAccess, isGuest, hasRole } = useAuth();

  if (loading) {
    return (
      <div style={{ width: '100vw', height: '100vh', backgroundColor: '#E8F5E9', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ color: '#5B7362', fontSize: '16px' }}>Loading...</div>
      </div>
    );
  }

  if (!user) return <Navigate to="/login" replace />;

  // Role-gated wrapper: redirects to "/" if user lacks access
  // Guest users are allowed through for view-only access (backend denyGuest blocks writes)
  const Gate = ({ roles, fullOnly, children }) => {
    if (isGuest) return children;
    if (fullOnly && !isFullAccess) return <Navigate to="/" replace />;
    if (roles && !isFullAccess && !roles.some((r) => hasRole(r))) return <Navigate to="/" replace />;
    return children;
  };

  return (
    <Layout>
      <PageViewTracker />
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/sales-pipeline" element={<SalesPipeline />} />
        <Route path="/sales-pipeline/:id" element={<LeadDetail />} />
        <Route path="/onboarding" element={<Onboarding />} />
        <Route path="/onboarding/:id" element={<OnboardingDetail />} />
        <Route path="/society-reg" element={<SocietyReg />} />
        <Route path="/royalty" element={<Royalty />} />
        <Route path="/members" element={<Members />} />
        <Route path="/members/:id" element={<MemberProfile />} />
        <Route path="/tracker" element={<Tracker />} />
        <Route path="/client-chat" element={<ClientChat />} />
        <Route path="/analytics" element={<Analytics />} />
        <Route path="/spoc-management" element={<Gate fullOnly><SpocManagement /></Gate>} />
        <Route path="/picklists" element={<Gate roles={['admin']}><PicklistManager /></Gate>} />
        <Route path="/activity" element={user.canViewActivity ? <Activity /> : <Navigate to="/" replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
};

const LoginGuard = () => {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (user) return <Navigate to="/" replace />;
  return <Login />;
};

const SessionTimeoutModal = () => {
  const { sessionExpired, dismissSessionExpired } = useAuth();
  if (!sessionExpired) return null;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(0,0,0,0.7)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 9999,
        backdropFilter: 'blur(4px)',
      }}
    >
      <div
        style={{
          width: '400px',
          padding: '36px',
          backgroundColor: '#FFFFFF',
          borderRadius: '16px',
          border: '1px solid rgba(165, 214, 167, 0.55)',
          textAlign: 'center',
        }}
      >
        {/* Clock icon */}
        <div style={{
          width: '64px',
          height: '64px',
          borderRadius: '50%',
          background: 'rgba(249, 168, 37, 0.12)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: '20px',
        }}>
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#7A4400" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
          </svg>
        </div>

        <h3 style={{ color: '#1B5E20', fontSize: '20px', fontWeight: 700, marginBottom: '8px' }}>
          Session Timed Out
        </h3>
        <p style={{ color: '#4A6851', fontSize: '14px', lineHeight: 1.6, marginBottom: '28px' }}>
          You have been logged out due to 30 minutes of inactivity. Please sign in again to continue.
        </p>

        <button
          onClick={dismissSessionExpired}
          style={{
            width: '100%',
            padding: '12px',
            borderRadius: '10px',
            border: 'none',
            background: 'linear-gradient(135deg, #1565C0, #1B5E20)',
            color: 'white',
            fontSize: '15px',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          Sign In Again
        </button>
      </div>
    </div>
  );
};

const GuestWriteBlockToast = () => {
  const { addToast } = useToast();

  useEffect(() => {
    const handleBlocked = () => addToast('Guest users have view-only access', 'error');
    window.addEventListener('mrm:guest-write-blocked', handleBlocked);
    return () => window.removeEventListener('mrm:guest-write-blocked', handleBlocked);
  }, [addToast]);

  return null;
};

const RouteCacheRefresh = () => {
  const location = useLocation();
  const { refreshActive } = useDataCache();

  useEffect(() => {
    const timer = window.setTimeout(refreshActive, 0);
    return () => window.clearTimeout(timer);
  }, [location.pathname, location.search, refreshActive]);

  return null;
};

function App() {
  return (
    <Router>
      <AuthProvider>
        <DataCacheProvider>
          <PicklistProvider>
            <ToastProvider>
              <GuestWriteBlockToast />
              <RouteCacheRefresh />
              <SessionTimeoutModal />
              <Routes>
                <Route path="/login" element={<LoginGuard />} />
                <Route path="/*" element={<ProtectedRoutes />} />
              </Routes>
            </ToastProvider>
          </PicklistProvider>
        </DataCacheProvider>
      </AuthProvider>
    </Router>
  );
}

export default App;
