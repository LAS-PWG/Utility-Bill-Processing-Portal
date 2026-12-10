import { useId } from 'react';

interface PortalLogoProps {
  className?: string;
}

export function PortalLogo({ className = 'h-8 w-8' }: PortalLogoProps) {
  const uid = useId().replace(/:/g, '');

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 128 128"
      fill="none"
      aria-hidden="true"
      className={`${className} drop-shadow-xs`}
    >
      <defs>
        <linearGradient id={`${uid}-bg`} x1="16" y1="8" x2="112" y2="120" gradientUnits="userSpaceOnUse">
          <stop offset="0%" style={{ stopColor: 'var(--portal-logo-bg-1, #131F38)' }} />
          <stop offset="55%" style={{ stopColor: 'var(--portal-logo-bg-2, #0B1222)' }} />
          <stop offset="100%" style={{ stopColor: 'var(--portal-logo-bg-3, #070C17)' }} />
        </linearGradient>
        <linearGradient id={`${uid}-rim`} x1="12" y1="12" x2="116" y2="116" gradientUnits="userSpaceOnUse">
          <stop offset="0%" style={{ stopColor: 'var(--portal-logo-rim-1, #334155)', stopOpacity: 0.85 }} />
          <stop offset="50%" style={{ stopColor: 'var(--portal-logo-rim-2, #1E293B)', stopOpacity: 0.45 }} />
          <stop offset="100%" style={{ stopColor: 'var(--portal-logo-rim-3, #0F172A)', stopOpacity: 0.9 }} />
        </linearGradient>
        <radialGradient id={`${uid}-glow`} cx="68" cy="64" r="44" gradientUnits="userSpaceOnUse">
          <stop
            offset="0%"
            style={{
              stopColor: 'var(--portal-logo-glow-1, #14B8A6)',
              stopOpacity: 'var(--portal-logo-glow-1-opacity, 0.34)',
            }}
          />
          <stop
            offset="55%"
            style={{
              stopColor: 'var(--portal-logo-glow-2, #2563EB)',
              stopOpacity: 'var(--portal-logo-glow-2-opacity, 0.16)',
            }}
          />
          <stop offset="100%" style={{ stopColor: 'var(--portal-logo-glow-3, #0B1222)', stopOpacity: 0 }} />
        </radialGradient>
        <linearGradient id={`${uid}-emerald`} x1="62" y1="30" x2="104" y2="96" gradientUnits="userSpaceOnUse">
          <stop offset="0%" style={{ stopColor: 'var(--portal-logo-emerald-1, #10B981)' }} />
          <stop offset="52%" style={{ stopColor: 'var(--portal-logo-emerald-2, #22C55E)' }} />
          <stop offset="100%" style={{ stopColor: 'var(--portal-logo-emerald-3, #34D399)' }} />
        </linearGradient>
        <linearGradient id={`${uid}-teal`} x1="42" y1="30" x2="84" y2="98" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0EA5E9" stopOpacity="0.92" />
          <stop offset="55%" stopColor="#14B8A6" stopOpacity="0.88" />
          <stop offset="100%" stopColor="#0D9488" stopOpacity="0.92" />
        </linearGradient>
        <linearGradient id={`${uid}-blue`} x1="22" y1="30" x2="62" y2="98" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3B82F6" />
          <stop offset="55%" stopColor="#2563EB" />
          <stop offset="100%" stopColor="#4338CA" />
        </linearGradient>
        <linearGradient id={`${uid}-edge-blue`} x1="24" y1="30" x2="64" y2="98" gradientUnits="userSpaceOnUse">
          <stop offset="0%" style={{ stopColor: 'var(--portal-logo-edge-blue-1, #93C5FD)', stopOpacity: 0.9 }} />
          <stop offset="100%" stopColor="#60A5FA" stopOpacity="0.35" />
        </linearGradient>
        <linearGradient id={`${uid}-edge-teal`} x1="44" y1="30" x2="84" y2="98" gradientUnits="userSpaceOnUse">
          <stop offset="0%" style={{ stopColor: 'var(--portal-logo-edge-teal-1, #67E8F9)', stopOpacity: 0.85 }} />
          <stop offset="100%" stopColor="#5EEAD4" stopOpacity="0.35" />
        </linearGradient>
        <linearGradient id={`${uid}-edge-emerald`} x1="64" y1="30" x2="104" y2="98" gradientUnits="userSpaceOnUse">
          <stop offset="0%" style={{ stopColor: 'var(--portal-logo-edge-emerald-1, #A7F3D0)', stopOpacity: 0.9 }} />
          <stop offset="100%" stopColor="#6EE7B7" stopOpacity="0.4" />
        </linearGradient>
        <linearGradient id={`${uid}-curl`} x1="78" y1="31" x2="94" y2="49" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ECFDF5" />
          <stop offset="55%" stopColor="#A7F3D0" />
          <stop offset="100%" stopColor="#34D399" />
        </linearGradient>
      </defs>

      <rect
        x="4"
        y="4"
        width="120"
        height="120"
        rx="28"
        fill={`url(#${uid}-bg)`}
        stroke={`url(#${uid}-rim)`}
        strokeWidth="2"
      />
      <circle cx="68" cy="64" r="46" fill={`url(#${uid}-glow)`} />

      <path
        d="M62 32 H79.5 C82.5 32 85.2 33.4 87 35.8 L99.5 52.5 L104.2 59.5 C106.2 62.2 106.2 65.8 104.2 68.5 L87 92.2 C85.2 94.6 82.4 96 79.4 96 H62 C59.8 96 58.6 93.4 60 91.7 L78.8 67.2 C80.3 65.3 80.3 62.7 78.8 60.8 L60 36.3 C58.6 34.6 59.8 32 62 32 Z"
        fill={`url(#${uid}-emerald)`}
        stroke={`url(#${uid}-edge-emerald)`}
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path
        d="M80.5 33.5 C82.2 38.5 81.2 44.8 83.8 47.4 C86.4 50 92.6 48.8 97.6 50.6 L95.5 47.6 C90.6 46.2 86.2 46.8 84.4 45 C82.6 43.2 83.2 38.4 81.6 33.8 Z"
        style={{
          fill: 'var(--portal-logo-curl-shadow, #064E3B)',
          fillOpacity: 'var(--portal-logo-curl-shadow-opacity, 0.45)',
        }}
      />
      <path
        d="M79.6 32.2 C82.4 35.8 81.8 42.2 84.3 44.7 C86.8 47.2 93.4 46.8 97.2 49.4 L87 35.8 C85.2 33.5 82.5 32.2 79.6 32.2 Z"
        fill={`url(#${uid}-curl)`}
        style={{ stroke: 'var(--portal-logo-curl-stroke, #D1FAE5)' }}
        strokeWidth="1"
        strokeLinejoin="round"
      />
      <path
        d="M42.5 32 H59.5 C62.5 32 65.3 33.4 67.1 35.8 L84.2 59.5 C86.2 62.2 86.2 65.8 84.2 68.5 L67.1 92.2 C65.3 94.6 62.5 96 59.5 96 H42.5 C40.3 96 39.1 93.4 40.5 91.7 L59.3 67.2 C60.8 65.3 60.8 62.7 59.3 60.8 L40.5 36.3 C39.1 34.6 40.3 32 42.5 32 Z"
        fill={`url(#${uid}-teal)`}
        stroke={`url(#${uid}-edge-teal)`}
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path
        d="M24 32 H40.5 C43.5 32 46.3 33.4 48.1 35.8 L65.2 59.5 C67.2 62.2 67.2 65.8 65.2 68.5 L48.1 92.2 C46.3 94.6 43.5 96 40.5 96 H24 C21.8 96 20.6 93.4 22 91.7 L40.8 67.2 C42.3 65.3 42.3 62.7 40.8 60.8 L22 36.3 C20.6 34.6 21.8 32 24 32 Z"
        fill={`url(#${uid}-blue)`}
        stroke={`url(#${uid}-edge-blue)`}
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}
