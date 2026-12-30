import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/theme.css';
import App from './App';

// Auto-recover once when a new GitHub Pages deployment invalidates stale lazy JS chunk hashes
if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    const key = 'gitwan_chunk_reload_ts';
    const now = Date.now();
    let last = 0;
    try {
      last = Number(sessionStorage.getItem(key) ?? 0);
    } catch {
      // ignore
    }
    if (now - last > 15_000) {
      event.preventDefault();
      try {
        sessionStorage.setItem(key, String(now));
      } catch {
        // ignore
      }
      window.location.reload();
    }
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Register offline-first PWA Service Worker on HTTPS / localhost
if (
  typeof window !== 'undefined' &&
  'serviceWorker' in navigator &&
  import.meta.env.PROD &&
  (window.location.protocol === 'https:' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1')
) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Service Worker registration is best-effort
    });
  });
}
