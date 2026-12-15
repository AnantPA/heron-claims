import '@fontsource-variable/public-sans';
import '@mantine/core/styles.css';
import '@mantine/dates/styles.css';
import '@mantine/notifications/styles.css';
import './styles.css';
import { Center, Loader, MantineProvider } from '@mantine/core';
import { ModalsProvider } from '@mantine/modals';
import { Notifications } from '@mantine/notifications';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import type { Role } from './api/types';
import { ErrorState } from './components/common';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Layout } from './components/Layout';
import { SessionProvider, useMe, useSession } from './lib/session';
import { ApiKeysPage } from './pages/admin/ApiKeys';
import { AuditPage } from './pages/admin/Audit';
import { OrgSettingsPage } from './pages/admin/OrgSettings';
import { ProcessingFailuresPage } from './pages/admin/ProcessingFailures';
import { ReportsPage } from './pages/admin/Reports';
import { RuleEditorPage } from './pages/admin/RuleEditor';
import { RulesPage } from './pages/admin/Rules';
import { UsersPage } from './pages/admin/Users';
import { WebhooksPage } from './pages/admin/Webhooks';
import { ClaimPage } from './pages/claim/ClaimPage';
import { ClaimsListPage } from './pages/ClaimsList';
import { ExportsPage } from './pages/Exports';
import { LoginPage } from './pages/Login';
import { PoliciesPage } from './pages/Policies';
import { ProfilePage } from './pages/Profile';
import { theme } from './theme';

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: true, staleTime: 10_000, retry: 1 } },
});

function Only({ roles, children }: { roles: Role[]; children: React.ReactNode }) {
  const { is } = useSession();
  return is(...roles) ? <>{children}</> : <Navigate to="/claims" replace />;
}

function App() {
  const me = useMe();
  if (me.isPending) return <Center mih="100vh"><Loader /></Center>;
  if (me.isError) return <Center mih="100vh" p="md"><ErrorStateStandalone error={me.error} retry={() => void me.refetch()} /></Center>;
  if (!me.data) return <LoginPage />;
  return (
    <SessionProvider me={me.data}>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Navigate to="/claims" replace />} />
          <Route path="claims" element={<ClaimsListPage />} />
          <Route path="claims/:id" element={<ClaimPage />} />
          <Route path="exports" element={<ExportsPage />} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="policies" element={<Only roles={['handler', 'admin']}><PoliciesPage /></Only>} />
          <Route path="reports" element={<Only roles={['admin']}><ReportsPage /></Only>} />
          <Route path="rules" element={<Only roles={['admin']}><RulesPage /></Only>} />
          <Route path="rules/new" element={<Only roles={['admin']}><RuleEditorPage /></Only>} />
          <Route path="rules/:id" element={<Only roles={['admin']}><RuleEditorPage /></Only>} />
          <Route path="processing-failures" element={<Only roles={['admin']}><ProcessingFailuresPage /></Only>} />
          <Route path="audit" element={<Only roles={['admin']}><AuditPage /></Only>} />
          <Route path="users" element={<Only roles={['admin']}><UsersPage /></Only>} />
          <Route path="api-keys" element={<Only roles={['admin']}><ApiKeysPage /></Only>} />
          <Route path="webhooks" element={<Only roles={['admin']}><WebhooksPage /></Only>} />
          <Route path="settings" element={<Only roles={['admin']}><OrgSettingsPage /></Only>} />
          <Route path="*" element={<Navigate to="/claims" replace />} />
        </Route>
      </Routes>
    </SessionProvider>
  );
}

// The session isn't known yet here, so this can't use session-aware components.
function ErrorStateStandalone({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorState error={error} onRetry={retry} />;
}

// The router wraps the notifications and modals too: their content is rendered by these providers,
// so a <Link> inside a notification or confirm dialog needs the router above them.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MantineProvider theme={theme} defaultColorScheme="light">
      <BrowserRouter>
        <Notifications position="top-right" />
        <QueryClientProvider client={queryClient}>
          <ModalsProvider>
            <ErrorBoundary fullPage>
              <App />
            </ErrorBoundary>
          </ModalsProvider>
        </QueryClientProvider>
      </BrowserRouter>
    </MantineProvider>
  </StrictMode>,
);
