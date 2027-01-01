import { useMemo } from 'react';
import { QrCode } from 'lucide-react';
import { buildQrSvgSync, shortenAttachmentUrlForQr } from '../utils/qrCodeSvg';

interface InlineBillQrCodeProps {
  rawUrl?: string;
  size?: number;
  label?: string;
}

/**
 * Compact inline QR code for a single ledger table row (e.g., only the
 * bill currently being processed) so a 12-month ledger still fits comfortably
 * on a Half-Letter (8.5" x 5.5") page.
 */
export function InlineBillQrCode({
  rawUrl,
  size = 42,
  label,
}: InlineBillQrCodeProps) {
  const rendered = useMemo(() => {
    const url = shortenAttachmentUrlForQr(rawUrl);
    if (!url) return null;
    return buildQrSvgSync(url, size, 1);
  }, [rawUrl, size]);

  if (!rendered) return null;

  return (
    <a
      href={rendered.url}
      target="_blank"
      rel="noopener noreferrer"
      title={`${label ? `${label} — ` : ''}${rendered.url}`}
      className="inline-block rounded border border-neutral-300 bg-white p-0.5 leading-none align-middle hover:border-blue-500"
      style={{ backgroundColor: '#ffffff' }}
    >
      <span
        className="block leading-none"
        dangerouslySetInnerHTML={{ __html: rendered.svgMarkup }}
      />
    </a>
  );
}

export interface LedgerQrItem {
  key: string;
  label: string;
  sublabel?: string;
  rawUrl?: string;
}

interface LedgerAttachmentQrStripProps {
  items: LedgerQrItem[];
  compact?: boolean;
}

export function LedgerAttachmentQrStrip({
  items,
  compact = false,
}: LedgerAttachmentQrStripProps) {
  const qrSize = compact ? 42 : 52;

  const rendered = useMemo(() => {
    const out: Array<{
      key: string;
      label: string;
      sublabel?: string;
      url: string;
      svgMarkup: string;
    }> = [];
    const seenUrls = new Set<string>();
    for (const item of items) {
      const url = shortenAttachmentUrlForQr(item.rawUrl);
      if (!url) continue;
      // Avoid duplicate QR tiles if the exact same bill file is linked twice
      if (seenUrls.has(url)) continue;
      seenUrls.add(url);
      const svg = buildQrSvgSync(url, qrSize, 2);
      if (!svg) continue;
      out.push({
        key: item.key,
        label: item.label,
        sublabel: item.sublabel,
        url: svg.url,
        svgMarkup: svg.svgMarkup,
      });
    }
    return out;
  }, [items, qrSize]);

  if (rendered.length === 0) return null;

  return (
    <div
      className={
        compact
          ? 'mt-1 border-t border-neutral-300 pt-1 break-inside-avoid'
          : 'mt-2 border-t border-neutral-300 pt-2 break-inside-avoid'
      }
    >
      <div
        className={
          compact
            ? 'flex items-center justify-between gap-2 mb-0.5 text-[7.5px] font-semibold uppercase tracking-wide text-neutral-600'
            : 'flex items-center justify-between gap-2 mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-neutral-600'
        }
      >
        <span className="inline-flex items-center gap-1">
          <QrCode className={compact ? 'h-2.5 w-2.5' : 'h-3 w-3'} />
          <span>Scanned Bill Attachments ({rendered.length}) — Scan to Open</span>
        </span>
        <span className="font-normal normal-case text-neutral-500">
          Read-only preview links
        </span>
      </div>

      <div
        className={
          compact
            ? 'flex flex-wrap items-start gap-1.5'
            : 'flex flex-wrap items-start gap-2.5'
        }
      >
        {rendered.map((tile) => (
          <a
            key={tile.key}
            href={tile.url}
            target="_blank"
            rel="noopener noreferrer"
            title={`${tile.label}${tile.sublabel ? ` (${tile.sublabel})` : ''} — ${tile.url}`}
            className={
              compact
                ? 'inline-flex flex-col items-center rounded border border-neutral-300 bg-white p-0.5 text-center hover:border-blue-500'
                : 'inline-flex flex-col items-center rounded border border-neutral-300 bg-white p-1 text-center hover:border-blue-500'
            }
            style={{ backgroundColor: '#ffffff' }}
          >
            <span
              className="block leading-none"
              dangerouslySetInnerHTML={{ __html: tile.svgMarkup }}
            />
            <span
              className={
                compact
                  ? 'mt-0.5 font-mono text-[7px] font-bold leading-none text-neutral-900 uppercase'
                  : 'mt-1 font-mono text-[9px] font-bold leading-none text-neutral-900 uppercase'
              }
              style={{ color: '#0a0a0a' }}
            >
              {tile.label}
            </span>
            {tile.sublabel && (
              <span
                className={
                  compact
                    ? 'font-mono text-[6.5px] leading-none text-neutral-600'
                    : 'font-mono text-[8px] leading-none text-neutral-600'
                }
                style={{ color: '#525252' }}
              >
                {tile.sublabel}
              </span>
            )}
          </a>
        ))}
      </div>
    </div>
  );
}
