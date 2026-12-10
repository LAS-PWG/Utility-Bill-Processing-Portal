import { ChangeEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  ExternalLink,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  RotateCw,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { resolveDocumentPreviewUrl } from '../services/billingService';

interface ScannedBillViewerProps {
  link: string;
  title: string;
  subtitle?: string;
}

interface LocalPreviewFile {
  name: string;
  url: string;
  isPdf: boolean;
}

export function ScannedBillViewer({ link, title, subtitle }: ScannedBillViewerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [localFile, setLocalFile] = useState<LocalPreviewFile | null>(null);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [imageLoadFailed, setImageLoadFailed] = useState(false);

  const resolved = useMemo(() => resolveDocumentPreviewUrl(link), [link]);

  // Reset transform & fallback state when switching records/links
  useEffect(() => {
    setZoom(1);
    setRotation(0);
    setImageLoadFailed(false);
  }, [link, localFile?.url]);

  // Revoke object URL on unmount or file swap
  useEffect(() => {
    return () => {
      if (localFile?.url) {
        URL.revokeObjectURL(localFile.url);
      }
    };
  }, [localFile]);

  const handleLocalFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (localFile?.url) {
      URL.revokeObjectURL(localFile.url);
    }
    const url = URL.createObjectURL(file);
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    setLocalFile({ name: file.name, url, isPdf });
    e.target.value = '';
  };

  const clearLocalFile = () => {
    if (localFile?.url) {
      URL.revokeObjectURL(localFile.url);
    }
    setLocalFile(null);
  };

  const isShowingLocalImage = Boolean(localFile && !localFile.isPdf);
  const isShowingRemoteImage = !localFile && resolved.kind === 'direct_image' && !imageLoadFailed;
  const showImageControls = isShowingLocalImage || isShowingRemoteImage;

  return (
    <div className="flex h-full min-h-[360px] flex-col bg-slate-50/60">
      {/* Compact Viewer Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2.5">
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold text-slate-900">
            {localFile ? localFile.name : title || 'Scanned Bill Preview'}
          </p>
          <p className="truncate text-[11px] text-slate-500">
            {localFile
              ? 'Local on-hand scan preview (browser only)'
              : resolved.kind === 'drive_file'
              ? 'Google Drive document preview'
              : resolved.kind === 'drive_folder'
              ? 'Google Drive linked folder'
              : subtitle || 'Linked scanned utility bill'}
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {showImageControls && (
            <div className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 p-0.5">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                aria-label="Zoom out"
                className="rounded p-1 text-slate-600 hover:bg-white hover:text-slate-900"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <span className="px-1.5 font-mono text-[11px] text-slate-600 tabular-nums">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
                aria-label="Zoom in"
                className="rounded p-1 text-slate-600 hover:bg-white hover:text-slate-900"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setRotation((r) => (r + 90) % 360)}
                aria-label="Rotate 90 degrees"
                className="rounded p-1 text-slate-600 hover:bg-white hover:text-slate-900"
              >
                <RotateCw className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {localFile ? (
            <button
              type="button"
              onClick={clearLocalFile}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <X className="h-3.5 w-3.5" />
              Close Local
            </button>
          ) : (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" />
              Local Scan
            </button>
          )}

          {resolved.kind !== 'none' && (
            <a
              href={resolved.originalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Open Link
            </a>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,image/*"
            onChange={handleLocalFileChange}
            className="hidden"
          />
        </div>
      </div>

      {/* Main Preview Canvas */}
      <div className="relative flex-1 overflow-auto">
        {localFile ? (
          localFile.isPdf ? (
            <iframe
              src={localFile.url}
              title={localFile.name}
              className="h-full min-h-[460px] w-full border-0 bg-white"
            />
          ) : (
            <div className="flex min-h-full items-center justify-center p-4">
              <img
                src={localFile.url}
                alt={localFile.name}
                referrerPolicy="no-referrer"
                style={{
                  transform: `scale(${zoom}) rotate(${rotation}deg)`,
                  transformOrigin: 'center center',
                }}
                className="max-h-[75vh] max-w-full rounded border border-slate-200 bg-white shadow-xs transition-transform duration-150"
              />
            </div>
          )
        ) : resolved.kind === 'none' ? (
          <div className="flex h-full min-h-[360px] flex-col items-center justify-center p-8 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-400">
              <FileText className="h-5 w-5" />
            </div>
            <p className="mt-4 text-sm font-medium text-slate-900">No Scanned Bill Link Available</p>
            <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-slate-500">
              Paste a Google Drive file or folder URL in the form, or load a local PDF/image scan
              to inspect the bill side-by-side while encoding.
            </p>
            <p className="mt-2 max-w-sm text-[11px] leading-relaxed text-slate-400">
              Tip: If <span className="font-mono">For_Process</span> uses clickable Drive Smart
              Chips, republish <span className="font-mono">Code.gs v2.1.1</span> in Apps Script to
              auto-extract links.
            </p>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="mt-5 inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
            >
              <Upload className="h-3.5 w-3.5" />
              Load Local PDF or Image
            </button>
          </div>
        ) : resolved.kind === 'direct_image' && !imageLoadFailed ? (
          <div className="flex min-h-full items-center justify-center p-4">
            <img
              src={resolved.embedUrl}
              alt={title || 'Scanned utility bill'}
              referrerPolicy="no-referrer"
              onError={() => setImageLoadFailed(true)}
              style={{
                transform: `scale(${zoom}) rotate(${rotation}deg)`,
                transformOrigin: 'center center',
              }}
              className="max-h-[75vh] max-w-full rounded border border-slate-200 bg-white shadow-xs transition-transform duration-150"
            />
          </div>
        ) : resolved.kind === 'direct_image' && imageLoadFailed ? (
          <div className="flex h-full min-h-[360px] flex-col items-center justify-center p-8 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-400">
              <ImageIcon className="h-5 w-5" />
            </div>
            <p className="mt-4 text-sm font-medium text-slate-900">Direct Image Preview Blocked</p>
            <p className="mt-1 max-w-sm text-xs text-slate-500">
              The linked image could not be embedded directly. Open it in a new tab or load a local
              copy for side-by-side verification.
            </p>
            <a
              href={resolved.originalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Open Scanned File
            </a>
          </div>
        ) : (
          <div className="flex h-full flex-col">
            {resolved.kind === 'drive_folder' && (
              <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-100/80 px-4 py-2 text-[11px] text-slate-600">
                <span className="inline-flex items-center gap-1.5 truncate">
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                  Drive folder linked — if private permissions block inline view, click Open Link.
                </span>
              </div>
            )}
            <iframe
              src={resolved.embedUrl}
              title={title || 'Linked Scanned Bill'}
              className="h-full min-h-[480px] w-full flex-1 border-0 bg-white"
              allow="autoplay"
            />
          </div>
        )}
      </div>
    </div>
  );
}
