import React, { lazy, Suspense } from 'react'
import ReactDOM from 'react-dom/client'
import '@fontsource/baloo-2/latin-600.css'
import '@fontsource/baloo-2/latin-800.css'
import './index.css'
import { applyBootPrefs, readBootPrefs } from './lib/bootPrefs'
import { noteArrival } from './lib/arrival'
import { armInstallPrompt, registerShell } from './lib/pwa'
import { watchForStaleChunks } from './lib/chunkRecovery'
import ErrorBoundary from './components/ErrorBoundary'
import OfflineNotice from './components/OfflineNotice'
import DoorGate from './components/DoorGate'
import FrontOfHouse from './components/FrontOfHouse'
import ConsentNotice from './components/ConsentNotice'
import BackendNotice from './components/BackendNotice'
import PlatformRuntime from './components/PlatformRuntime'
import BootScreen from './components/BootScreen'
import { legalKind } from './lib/legalRoutes'
import { isAdminPath } from './lib/publicPaths'
import { detectAvif } from './lib/preloadArt'
import { SupabaseProvider } from './integrations/supabase/auth'

// The game (the store, the menu, the card catalog) is its own chunk. The
// landing and the age gate paint from this file. The chunk is fetched when
// the door is on screen (DoorGate), or immediately for a device that has
// already passed, because that is when its children render.
const App = lazy(() => import('./App.jsx'))

const LegalPage = lazy(() => import('./components/LegalPage'))
const AdminDashboard = lazy(() => import('./components/AdminDashboard'))

// Whether this visit came through a link a player shared, read before App's
// effects strip the address. Memory only; see lib/arrival.js.
noteArrival(window.location.search)
// The door's motion, type size and palette, from the persist record, before
// the game chunk arrives. The store takes the same attributes over once it loads.
applyBootPrefs(readBootPrefs())
// Answer "does this browser take AVIF?" before any card art is preloaded in
// script, so those preloads ask for the file the page's <picture> will use.
detectAvif()
// A page that outlives a deploy asks for chunks that are gone, and nothing but
// a reload brings them back: reload for it, where that costs the player
// nothing (src/lib/chunkRecovery.js). Before anything lazy is asked for.
watchForStaleChunks()
// The static landing is for browsers that do not run JavaScript. Once React
// is up it would sit in the document as a second set of links, which a
// turned-away device is not supposed to have.
document.getElementById('seo-landing')?.remove()

try {
  // Analytics start in the door (DoorGate), once a device has been let in: a
  // player under 18 never loads the SDK. They used to start here, before
  // anything was drawn.
  const root = ReactDOM.createRoot(document.getElementById('root'));

  registerShell();
  // Before the door, so a prompt that fires while the player is still
  // answering is still there when the menu mounts.
  armInstallPrompt();

  root.render(
    <React.StrictMode>
      <ErrorBoundary>
          {/* Outside the door and the session, so a signed-out player and a
              player still at the age gate hear it too. It renders nothing
              while the device is online. */}
          <OfflineNotice />
          {/* No BrowserRouter and no QueryClientProvider. Neither had a
              consumer: there is no Route, Link, useNavigate or useParams
              anywhere — navigation is the `currentScreen` state in App — and
              no useQuery either, so the query client existed only so auth.jsx
              could invalidate a key nothing had ever registered. Two runtime
              dependencies on the boot path, doing nothing.

              The door gates all of it, the password-reset landing included
              (see DoorGate). For a device that has been let in it renders
              its children and nothing else, so what follows is the game as
              it always was. */}
          {legalKind(window.location.pathname) ? (
            <Suspense fallback={null}>
              <LegalPage kind={legalKind(window.location.pathname)} />
            </Suspense>
          ) : (
            <FrontOfHouse>
              <DoorGate>
                <SupabaseProvider>
                  <ConsentNotice />
                  <BackendNotice />
                  <PlatformRuntime />
                  <Suspense fallback={<BootScreen />}>
                    {isAdminPath(window.location.pathname) ? (
                      <AdminDashboard />
                    ) : (
                      <App />
                    )}
                  </Suspense>
                </SupabaseProvider>
              </DoorGate>
            </FrontOfHouse>
          )}
      </ErrorBoundary>
    </React.StrictMode>
  );
} catch (error) {
  console.error('Error in main.jsx:', error);
}