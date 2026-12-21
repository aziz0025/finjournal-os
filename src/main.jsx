import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';
import {
  checkForAppUpdate, recoverFromStaleBuild, registerServiceWorker,
} from './lib/serviceWorker.js';

/* v13.16.0: register the service worker for every page (previously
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

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
