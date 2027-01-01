import QRCode from 'qrcode';
import { sanitizeExternalUrl } from '../services/billingService';

export interface QrSvgResult {
  url: string;
  version: number;
  modulesSize: number;
  svgMarkup: string;
}

/**
 * Shortens a Google Drive file URL in memory (zero DB storage) to its compact
 * read-only `/preview` form while preserving `resourcekey` if present.
 * Non-Drive HTTP(S) URLs are returned trimmed as-is.
 */
export function shortenAttachmentUrlForQr(rawUrl?: string): string {
  const safe = sanitizeExternalUrl(rawUrl);
  if (!safe) return '';
  const idMatch =
    safe.match(/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]{10,})/i) ||
    safe.match(/drive\.google\.com\/open\?[^#]*\bid=([A-Za-z0-9_-]{10,})/i) ||
    safe.match(/drive\.google\.com\/uc\?[^#]*\bid=([A-Za-z0-9_-]{10,})/i);
  if (idMatch) {
    const rkMatch = safe.match(/[?&]resourcekey=([^&#]+)/i);
    const rk = rkMatch ? `?resourcekey=${rkMatch[1]}` : '';
    return `https://drive.google.com/file/d/${idMatch[1]}/preview${rk}`;
  }
  return safe;
}

/**
 * Synchronously generates a crisp vector SVG QR code using `qrcode`'s
 * ISO/IEC 18004 encoder so print layouts and half-letter height measurement
 * work immediately with zero async flicker.
 */
export function buildQrSvgSync(text: string, sizePx: number, quietZone = 2): QrSvgResult | null {
  const clean = (text || '').trim();
  if (!clean) return null;
  try {
    const qr = QRCode.create(clean, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    const data = qr.modules.data;
    const dim = count + quietZone * 2;
    let path = '';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (data[r * count + c]) {
          path += `M${c + quietZone},${r + quietZone}h1v1h-1z`;
        }
      }
    }
    const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" width="${sizePx}" height="${sizePx}" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges" role="img" aria-label="Attachment QR"><rect width="${dim}" height="${dim}" fill="#ffffff"/><path d="${path}" fill="#000000"/></svg>`;
    return {
      url: clean,
      version: qr.version,
      modulesSize: count,
      svgMarkup,
    };
  } catch {
    return null;
  }
}
