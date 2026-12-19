import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../index.css';
import { OfflineIndicator, PWAUpdatePrompt } from '../components/PWAInstallButton';
import { OnlinePaymentDeskApp } from './OnlinePaymentDeskApp';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <OnlinePaymentDeskApp />
    <OfflineIndicator />
    <PWAUpdatePrompt />
  </StrictMode>
);
