import JSZip from 'jszip';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { resolveZipPath, type ParsedEpubBook } from './epubEngine';
import { PAPER_PRESETS, type TransformSettings } from './presets';

export interface EpubExportProgress {
  current: number;
  total: number;
  label: string;
}

function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return [r, g, b];
}

function buildVellumEpubCss(settings: TransformSettings): string {
  const preset = PAPER_PRESETS[settings.presetId] ?? PAPER_PRESETS['true-dark'];
  const linkColor = preset.isDark ? '#8AB4F8' : '#1A4B8C';

  return `/* Vellum Eye-Comfort Stylesheet (${preset.name}) */
html, body {
  background-color: ${preset.paperHex} !important;
  color: ${preset.inkHex} !important;
  line-height: 1.65 !important;
}
body * {
  background-color: transparent !important;
  color: inherit !important;
}
a, a * {
  color: ${linkColor} !important;
}
img, svg, picture {
  background-color: transparent !important;
  filter: none !important;
}
`;
}

function relativeCssPath(fromHtmlPath: string, toCssPath: string): string {
  const fromParts = fromHtmlPath.split('/').slice(0, -1);
  const toParts = toCssPath.split('/');
  let common = 0;
  while (
    common < fromParts.length &&
    common < toParts.length - 1 &&
    fromParts[common] === toParts[common]
  ) {
    common++;
  }
  const ups = '../'.repeat(fromParts.length - common);
  return `${ups}${toParts.slice(common).join('/')}`;
}

/**
 * Exports a new styled .epub file with Vellum's active eye-comfort CSS injected
 * into every chapter while preserving original images and EPUB structure.
 */
export async function exportStyledEpub(
  originalBytes: Uint8Array,
  settings: TransformSettings,
  originalFileName: string,
  onProgress?: (p: EpubExportProgress) => void
): Promise<{ bytes: Uint8Array; fileName: string }> {
  const zip = await JSZip.loadAsync(originalBytes);
  const preset = PAPER_PRESETS[settings.presetId] ?? PAPER_PRESETS['true-dark'];
  const baseName = originalFileName.replace(/\.epub$/i, '') || 'book';

  const containerFile = zip.file('META-INF/container.xml');
  if (!containerFile) {
    throw new Error('Invalid EPUB archive: missing container.xml.');
  }

  const containerText = await containerFile.async('text');
  const opfMatch = containerText.match(/full-path=["']([^"']+)["']/i);
  const opfPath = opfMatch?.[1];
  if (!opfPath) {
    throw new Error('Could not locate OPF package inside EPUB.');
  }

  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const cssPath = `${opfDir}vellum-theme.css`;
  zip.file(cssPath, buildVellumEpubCss(settings));

  // Inject <link> into all HTML / XHTML chapter files
  const htmlFiles = Object.keys(zip.files).filter((path) => /\.(xhtml|html|htm)$/i.test(path));
  const total = Math.max(1, htmlFiles.length);

  for (let i = 0; i < htmlFiles.length; i++) {
    const path = htmlFiles[i];
    onProgress?.({
      current: i + 1,
      total,
      label: `Styling chapter file ${i + 1} of ${total}…`,
    });

    const fileObj = zip.file(path);
    if (!fileObj) continue;
    const content = await fileObj.async('text');
    const relHref = relativeCssPath(path, cssPath);
    const linkTag = `<link rel="stylesheet" type="text/css" href="${relHref}" />`;

    let updated = content;
    if (/<\/head>/i.test(updated)) {
      updated = updated.replace(/<\/head>/i, `${linkTag}\n</head>`);
    } else if (/<body/i.test(updated)) {
      updated = updated.replace(/<body/i, `<head>${linkTag}</head><body`);
    }
    zip.file(path, updated);
  }

  // Register vellum-theme.css in OPF manifest if not already present
  const opfFile = zip.file(opfPath);
  if (opfFile) {
    const opfText = await opfFile.async('text');
    if (!opfText.includes('vellum-theme.css') && /<\/manifest>/i.test(opfText)) {
      const manifestItem = `<item id="vellum-theme-css" href="vellum-theme.css" media-type="text/css" />`;
      zip.file(opfPath, opfText.replace(/<\/manifest>/i, `  ${manifestItem}\n  </manifest>`));
    }
  }

  // Build spec-compliant EPUB with uncompressed mimetype entry first
  onProgress?.({ current: total, total, label: 'Packaging styled EPUB…' });
  const outZip = new JSZip();
  outZip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

  for (const [path, fileObj] of Object.entries(zip.files)) {
    if (fileObj.dir || path === 'mimetype') continue;
    const data = await fileObj.async('uint8array');
    outZip.file(path, data, { compression: 'DEFLATE' });
  }

  const outBytes = await outZip.generateAsync({
    type: 'uint8array',
    mimeType: 'application/epub+zip',
  });

  return {
    bytes: outBytes,
    fileName: `${baseName}-vellum-${preset.id}.epub`,
  };
}

/**
 * Normalizes Unicode punctuation to WinAnsi-safe text so pdf-lib's StandardFonts
 * render cleanly without encoding errors on arbitrary EPUB books.
 */
function toWinAnsiSafe(input: string): string {
  return input
    .replace(/[\u2018\u2019\u201A]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/\u2014/g, ' - ')
    .replace(/\u2013/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ')
    .replace(/\u2022/g, '*')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

type ContentBlock =
  | { kind: 'h1' | 'h2' | 'p'; text: string }
  | { kind: 'img'; src: string };

function extractBlocksFromHtml(html: string): ContentBlock[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<div>${html}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return [];

  const blocks: ContentBlock[] = [];
  const blockTags = new Set(['H1', 'H2', 'H3', 'H4', 'P', 'LI', 'BLOCKQUOTE', 'PRE']);

  function getImgSrc(el: Element): string | null {
    return el.getAttribute('src') ?? el.getAttribute('xlink:href') ?? el.getAttribute('href');
  }

  function walk(node: Element) {
    const tag = node.tagName.toUpperCase();

    if (tag === 'IMG' || tag === 'IMAGE') {
      const src = getImgSrc(node);
      if (src) blocks.push({ kind: 'img', src });
      return;
    }

    if (tag === 'SVG') {
      const nestedImgs = Array.from(node.querySelectorAll('*')).filter(
        (el) => el.localName.toLowerCase() === 'image'
      );
      if (nestedImgs.length > 0) {
        for (const nestedImg of nestedImgs) {
          const src = getImgSrc(nestedImg);
          if (src) blocks.push({ kind: 'img', src });
        }
      } else {
        // Pure vector SVG diagram -> serialize to data URL so canvas can embed it cleanly
        const svgMarkup = new XMLSerializer().serializeToString(node);
        const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
        blocks.push({ kind: 'img', src: svgDataUrl });
      }
      return;
    }

    if (blockTags.has(tag)) {
      // Preserve any inline images inside paragraphs/figures in order
      const inlineImgs = Array.from(node.querySelectorAll('img, image'));
      const text = toWinAnsiSafe(node.textContent ?? '');
      if (text) {
        const kind: 'h1' | 'h2' | 'p' =
          tag === 'H1' ? 'h1' : tag === 'H2' || tag === 'H3' || tag === 'H4' ? 'h2' : 'p';
        blocks.push({ kind, text: tag === 'LI' ? `* ${text}` : text });
      }
      for (const img of inlineImgs) {
        const src = getImgSrc(img);
        if (src) blocks.push({ kind: 'img', src });
      }
      return;
    }

    let hasStructuredChild = false;
    for (const child of Array.from(node.children)) {
      const cTag = child.tagName.toUpperCase();
      if (
        blockTags.has(cTag) ||
        cTag === 'IMG' ||
        cTag === 'IMAGE' ||
        cTag === 'SVG' ||
        child.querySelector('p, h1, h2, h3, li, img, image, svg')
      ) {
        hasStructuredChild = true;
        break;
      }
    }

    if (hasStructuredChild) {
      for (const child of Array.from(node.children)) {
        walk(child);
      }
    } else {
      const text = toWinAnsiSafe(node.textContent ?? '');
      if (text) {
        blocks.push({ kind: 'p', text });
      }
    }
  }

  for (const child of Array.from(root.children)) {
    walk(child);
  }

  if (blocks.length === 0) {
    const fallback = toWinAnsiSafe(root.textContent ?? '');
    if (fallback) blocks.push({ kind: 'p', text: fallback });
  }

  return blocks;
}

async function rasterizeImageUrlToPng(url: string): Promise<Uint8Array | null> {
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Image load failed'));
      img.src = url;
    });
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) return null;

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, w, h);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/png')
    );
    if (!blob) return null;
    return new Uint8Array(await blob.arrayBuffer());
  } catch {
    return null;
  }
}

async function embedImageFromUrl(pdfDoc: PDFDocument, url: string) {
  try {
    const res = await fetch(url);
    if (res.ok) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length >= 8) {
        // Try fast direct JPEG / PNG embedding first; if pdf-lib rejects (e.g. CMYK/progressive/interlaced),
        // fall through to canvas re-encoding below so the image is never silently dropped.
        try {
          if (bytes[0] === 0xff && bytes[1] === 0xd8) {
            return await pdfDoc.embedJpg(bytes);
          }
          if (
            bytes[0] === 0x89 &&
            bytes[1] === 0x50 &&
            bytes[2] === 0x4e &&
            bytes[3] === 0x47
          ) {
            return await pdfDoc.embedPng(bytes);
          }
        } catch {
          // Fall through to canvas PNG re-encoding
        }
      }
    }

    // Universal fallback: decode via browser <img> + <canvas> into standard 8-bit sRGB PNG
    const pngBytes = await rasterizeImageUrlToPng(url);
    if (pngBytes) {
      return await pdfDoc.embedPng(pngBytes);
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Converts a parsed EPUB book into a cleanly typeset, searchable True Vector PDF
 * styled in the active Vellum eye-comfort preset.
 */
export async function exportEpubToVectorPdf(
  book: ParsedEpubBook,
  settings: TransformSettings,
  originalFileName: string,
  onProgress?: (p: EpubExportProgress) => void
): Promise<{ bytes: Uint8Array; fileName: string }> {
  const pdfDoc = await PDFDocument.create();
  const preset = PAPER_PRESETS[settings.presetId] ?? PAPER_PRESETS['true-dark'];
  const baseName = originalFileName.replace(/\.epub$/i, '') || 'book';

  pdfDoc.setTitle(`${book.title} (${preset.name})`);
  if (book.author) pdfDoc.setAuthor(book.author);
  pdfDoc.setProducer('Vellum EPUB to Vector PDF Converter');

  const serif = await pdfDoc.embedFont(StandardFonts.TimesRoman);
  const serifBold = await pdfDoc.embedFont(StandardFonts.TimesRomanBold);
  const sans = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const [bgR, bgG, bgB] = hexToRgbTuple(preset.paperHex);
  const [inkR, inkG, inkB] = hexToRgbTuple(preset.inkHex);
  const bgColor = rgb(bgR, bgG, bgB);
  const inkColor = rgb(inkR, inkG, inkB);
  const mutedColor = rgb(
    inkR * 0.65 + bgR * 0.35,
    inkG * 0.65 + bgG * 0.35,
    inkB * 0.65 + bgB * 0.35
  );

  const pageWidth = 612;
  const pageHeight = 792;
  const marginX = 64;
  const marginTop = 64;
  const marginBottom = 58;
  const maxWidth = pageWidth - marginX * 2;

  let pageNumber = 0;

  function addStyledPage() {
    pageNumber++;
    const page = pdfDoc.addPage([pageWidth, pageHeight]);
    page.drawRectangle({
      x: 0,
      y: 0,
      width: pageWidth,
      height: pageHeight,
      color: bgColor,
    });
    page.drawText(String(pageNumber), {
      x: pageWidth / 2 - 6,
      y: 26,
      size: 9,
      font: sans,
      color: mutedColor,
    });
    return page;
  }

  const totalChapters = book.chapters.length;

  for (let c = 0; c < totalChapters; c++) {
    const chapter = book.chapters[c];
    onProgress?.({
      current: c + 1,
      total: totalChapters,
      label: `Converting chapter ${c + 1} of ${totalChapters} to Vector PDF…`,
    });

    const blocks = extractBlocksFromHtml(chapter.html);
    if (blocks.length === 0) continue;

    let page = addStyledPage();
    let y = pageHeight - marginTop;

    const maxImgHeight = pageHeight - marginTop - marginBottom;

    for (const block of blocks) {
      if (block.kind === 'img') {
        const embedded = await embedImageFromUrl(pdfDoc, block.src);
        if (!embedded) continue;

        const scaleFactor = Math.min(
          1,
          maxWidth / Math.max(1, embedded.width),
          maxImgHeight / Math.max(1, embedded.height)
        );
        const drawW = embedded.width * scaleFactor;
        const drawH = embedded.height * scaleFactor;

        if (y - drawH < marginBottom) {
          page = addStyledPage();
          y = pageHeight - marginTop;
        }

        const drawX = marginX + (maxWidth - drawW) / 2;
        page.drawImage(embedded, {
          x: drawX,
          y: y - drawH,
          width: drawW,
          height: drawH,
        });
        y -= drawH + 14;
        continue;
      }

      const font = block.kind === 'p' ? serif : serifBold;
      const fontSize = block.kind === 'h1' ? 18 : block.kind === 'h2' ? 14 : 11.5;
      const lineHeight = block.kind === 'h1' ? 24 : block.kind === 'h2' ? 20 : 17.5;
      const spaceAfter = block.kind === 'p' ? 8 : 12;

      const words = block.text.split(' ');
      let line = '';

      for (const word of words) {
        const candidate = line ? `${line} ${word}` : word;
        let width = 0;
        try {
          width = font.widthOfTextAtSize(candidate, fontSize);
        } catch {
          width = candidate.length * fontSize * 0.55;
        }

        if (width > maxWidth && line) {
          if (y - lineHeight < marginBottom) {
            page = addStyledPage();
            y = pageHeight - marginTop;
          }
          page.drawText(line, { x: marginX, y, size: fontSize, font, color: inkColor });
          y -= lineHeight;
          line = word;
        } else {
          line = candidate;
        }
      }

      if (line) {
        if (y - lineHeight < marginBottom) {
          page = addStyledPage();
          y = pageHeight - marginTop;
        }
        page.drawText(line, { x: marginX, y, size: fontSize, font, color: inkColor });
        y -= lineHeight;
      }

      y -= spaceAfter;
    }
  }

  // Fallback page if book had no extractable text
  if (pdfDoc.getPageCount() === 0) {
    const p = addStyledPage();
    p.drawText(toWinAnsiSafe(book.title), {
      x: marginX,
      y: pageHeight - 100,
      size: 16,
      font: serifBold,
      color: inkColor,
    });
  }

  onProgress?.({ current: totalChapters, total: totalChapters, label: 'Saving Vector PDF…' });
  const bytes = await pdfDoc.save({ useObjectStreams: true });

  return {
    bytes,
    fileName: `${baseName}-vellum-${preset.id}.pdf`,
  };
}

export function triggerFileDownload(bytes: Uint8Array, fileName: string, mimeType: string): void {
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// Re-export resolveZipPath so callers can share path helpers if needed
export { resolveZipPath };
