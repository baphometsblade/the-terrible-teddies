import { Suspense } from 'react';
import { SupabaseProvider } from '@/integrations/supabase/auth';
import ConsentNotice from './ConsentNotice';
import BackendNotice from './BackendNotice';
import PlatformRuntime from './PlatformRuntime';
import BootScreen from './BootScreen';
import { isAdminPath } from '@/lib/publicPaths';
import { lazyRetry } from '@/lib/lazyRetry';

// The account and the game, one chunk behind the age gate. The public
// landing and the door paint without it. App stays a further split so the
// shell can note a recovery link (auth.jsx, at module load) while the menu
// chunk is still on its way.
const App = lazyRetry(() => import('../App.jsx'), { patient: true });
const AdminDashboard = lazyRetry(() => import('./AdminDashboard'), { patient: true });

const GameShell = () => (
  <SupabaseProvider>
    <ConsentNotice />
    <BackendNotice />
    <PlatformRuntime />
    <Suspense fallback={<BootScreen />}>
      {isAdminPath(window.location.pathname) ? <AdminDashboard /> : <App />}
    </Suspense>
  </SupabaseProvider>
);

export default GameShell;
