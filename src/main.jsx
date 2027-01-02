/* FinJournal OS v13.18.1. */
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import '@fontsource-variable/archivo/wdth.css';
import '@fontsource-variable/vazirmatn/wght.css';
import './styles.css';
import './design.css';
import './depths.css';
import './plumage.css';
import './calm.css';
import {
  checkForAppUpdate, recoverFromStaleBuild, registerServiceWorker,
} from './lib/serviceWorker.js';
import { normalizeLaunchHash } from './routing.js';
import { takeCtraderCode } from './lib/ctraderLink.js';
import { initI18n } from './lib/i18n.js';

/* v13.17.9 launch rule, before anything renders: every fresh app
 * launch, reopen or refresh starts on Home (Dashboard), whatever
 * hash the browser restored — an explicit deep link opened as a
 * fresh launch (for example #/reports) also goes Home. The initial
 * hash is rewritten to #/dashboard with history.replaceState here,
 * before createRoot/render, so the restored section never flashes.
 * In-session navigation, hash changes and back/forward afterwards
 * work normally (App's hashchange listener). */
normalizeLaunchHash();
takeCtraderCode(); // back from cTrader's permission page

/* v13.16.0 (preserved in v13.17.9): register the service worker for every page (previously
 * only Market did), check for a newer deployed build in parallel
 * (Home renders first — never blocked on the check), and recover
 * automatically if a lazy chunk/preload fails because this running
 * build is stale after a deploy. No manual refresh. */
registerServiceWorker();
checkForAppUpdate();
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  recoverFromStaleBuild();
});

/* v13.17.9: apply the device language (English by default;
 * Deutsch / فارسی load their dictionary chunk) before first
 * render, so the sign-in screen and Home never flash English
 * first. A dictionary load failure still renders the app. */
initI18n().finally(() => {
  createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
});
