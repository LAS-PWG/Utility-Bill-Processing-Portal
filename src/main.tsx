import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {OfflineIndicator, PWAUpdatePrompt} from './components/PWAInstallButton.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <>
    <App />
    <OfflineIndicator />
    <PWAUpdatePrompt />
  </>
);
