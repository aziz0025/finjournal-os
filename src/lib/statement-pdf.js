/**
 * PDF text extraction for bank statement import (v13.6.0).
 *
 * pdf.js is loaded lazily (dynamic import) so the main bundle stays
 * light — the pdf.js chunk and its worker are only fetched when the
 * user actually imports a PDF statement. Items are grouped into
 * visual lines by their y position and keep their x positions, so
 * the parser can tell a Soll column from a Haben column (and Money
 * out from Money in) instead of guessing a sign.
 */

/** Group pdf.js text items of one page into positioned lines. */
export function linesFromTextItems(items, page = 1) {
  const placed = (items || [])
    .filter((it) => it && typeof it.str === 'string' && it.str.trim() !== '')
    .map((it) => ({
      str: it.str,
      x: it.transform?.[4] ?? 0,
      y: it.transform?.[5] ?? 0,
      width: it.width ?? 0,
    }))
    .sort((a, b) => (b.y - a.y) || (a.x - b.x));
  const lines = [];
  for (const item of placed) {
    const line = lines.find((l) => Math.abs(l.y - item.y) <= 2.5);
    if (line) line.items.push(item);
    else lines.push({ y: item.y, items: [item] });
  }
  return lines
    .sort((a, b) => b.y - a.y)
    .map((line) => {
      const items = [...line.items].sort((a, b) => a.x - b.x);
      return {
        page,
        y: line.y,
        items,
        text: items.map((it) => it.str.trim()).filter(Boolean).join(' '),
      };
    })
    .filter((l) => l.text);
}

/**
 * Extract positioned lines from PDF bytes with a pdf.js module.
 * Split from the browser loader so tests can inject the Node
 * (legacy) build and parse a real generated PDF.
 */
export async function extractPdfLinesWith(pdfjs, data) {
  // Copy into a plain Uint8Array: pdf.js rejects Node Buffers, and
  // the browser passes an ArrayBuffer.
  const bytes = new Uint8Array(data);
  const loadingTask = pdfjs.getDocument({ data: bytes });
  const pdf = await loadingTask.promise;
  try {
    const lines = [];
    for (let pageNo = 1; pageNo <= pdf.numPages; pageNo += 1) {
      const page = await pdf.getPage(pageNo);
      const content = await page.getTextContent();
      lines.push(...linesFromTextItems(content.items, pageNo));
    }
    return lines.map((l, i) => ({ ...l, line: i + 1 }));
  } finally {
    await pdf.destroy?.().catch(() => {});
  }
}

/** Browser entry point: lazy-load pdf.js + worker, then extract. */
export async function extractPdfLines(data) {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return extractPdfLinesWith(pdfjs, data);
}
