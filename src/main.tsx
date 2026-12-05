import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

function syncPwaRootClass(): void {
  if (typeof window === 'undefined') return;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  const isStandalone =
    nav.standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    window.matchMedia?.('(display-mode: minimal-ui)').matches === true ||
    window.matchMedia?.('(display-mode: fullscreen)').matches === true;

  document.documentElement.classList.toggle('nova-pwa', isStandalone);
}

syncPwaRootClass();
if (typeof window !== 'undefined' && window.matchMedia) {
  const mql = window.matchMedia('(display-mode: standalone)');
  mql.addEventListener?.('change', syncPwaRootClass);
}

registerSW({ immediate: true });

createRoot(document.getElementById('root')!).render(<App />);
