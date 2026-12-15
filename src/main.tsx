import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import {OfflineIndicator} from './components/PWAInstallButton.tsx';
import './index.css';

// Register service worker for PWA installability and automatic background updates.
registerSW({immediate: true});

createRoot(document.getElementById('root')!).render(
  <>
    <App />
    <OfflineIndicator />
  </>
);
