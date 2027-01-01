import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

/**
 * Lazy-loaded multi-page PDF rasterizer using `pdfjs-dist`.
 * Rasterizes every page of a base64-encoded PDF into crisp PNG data URLs
 * so multi-page Google Drive SOA bills print cleanly on full Letter Portrait pages.
 */

const renderedPagesCache = new Map<string, string[]>();

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = window.atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function getCachedRenderedPdfPages(cacheKey: string): string[] | undefined {
  return renderedPagesCache.get(cacheKey);
}

export async function renderBase64PdfToPageImages(
  cacheKey: string,
  base64: string,
  scale = 1.85
): Promise<string[]> {
  const cached = renderedPagesCache.get(cacheKey);
  if (cached && cached.length > 0) return cached;

  const pdfjs = await import('pdfjs-dist');
  // Configure worker via Vite-resolved static asset URL (works on dev & subpath builds)
  if (!pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  }

  const data = base64ToUint8Array(base64);
  const loadingTask = pdfjs.getDocument({ data });
  const pdf = await loadingTask.promise;

  const pageImages: string[] = [];
  const maxPages = Math.min(pdf.numPages, 25); // safety cap per single bill PDF

  for (let pageNum = 1; pageNum <= maxPages; pageNum += 1) {
    const page = await pdf.getPage(pageNum);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);

    // Fill white background so transparent PDFs print crisply
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: ctx,
      viewport,
      canvas,
    }).promise;

    pageImages.push(canvas.toDataURL('image/png'));
  }

  if (pageImages.length > 0) {
    renderedPagesCache.set(cacheKey, pageImages);
  }
  return pageImages;
}
