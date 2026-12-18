import JSZip from 'jszip';

export interface EpubChapter {
  index: number; // 1-based chapter index
  id: string;
  href: string;
  title: string;
  html: string;
}

export interface ParsedEpubBook {
  title: string;
  author: string;
  chapters: EpubChapter[];
  dispose: () => void;
}

function dirname(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? '' : path.slice(0, idx + 1);
}

export function resolveZipPath(baseDir: string, relativeHref: string): string {
  const cleanHref = relativeHref.split('#')[0].split('?')[0];
  let decoded = cleanHref;
  try {
    decoded = decodeURIComponent(cleanHref);
  } catch {
    // Keep original if malformed URI sequence
  }
  const combined = decoded.startsWith('/') ? decoded.slice(1) : `${baseDir}${decoded}`;
  const parts: string[] = [];
  for (const seg of combined.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join('/');
}

function findZipFile(zip: JSZip, targetPath: string): JSZip.JSZipObject | null {
  const exact = zip.file(targetPath);
  if (exact) return exact;
  const lower = targetPath.toLowerCase();
  for (const key of Object.keys(zip.files)) {
    if (key.toLowerCase() === lower) {
      return zip.files[key];
    }
  }
  return null;
}

function parseXml(text: string): Document {
  const parser = new DOMParser();
  const xml = parser.parseFromString(text, 'application/xml');
  if (xml.querySelector('parsererror')) {
    return parser.parseFromString(text, 'text/html');
  }
  return xml;
}

function guessImageMimeType(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  return 'application/octet-stream';
}

function readImageHref(el: Element): string | null {
  return (
    el.getAttribute('src') ??
    el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ??
    el.getAttribute('xlink:href') ??
    el.getAttribute('href')
  );
}

function getElementsByLocalName(root: Document | Element, localName: string): Element[] {
  const all = Array.from(root.getElementsByTagName('*'));
  const target = localName.toLowerCase();
  return all.filter((el) => el.localName.toLowerCase() === target);
}

/**
 * Extracts a clean, sanitized chapter HTML string with embedded images resolved to Blob URLs
 * and hardcoded foreground/background colors stripped so Vellum themes apply cleanly.
 */
async function sanitizeChapterHtml(
  rawHtml: string,
  chapterDir: string,
  zip: JSZip,
  blobUrlCache: Map<string, string>
): Promise<{ html: string; headingTitle: string | null }> {
  const parser = new DOMParser();
  let doc = parser.parseFromString(rawHtml, 'application/xhtml+xml');
  if (doc.querySelector('parsererror') || !doc.body) {
    doc = parser.parseFromString(rawHtml, 'text/html');
  }

  const body = doc.body ?? doc.documentElement;
  if (!body) {
    return { html: '', headingTitle: null };
  }

  // Remove executable or unsupported elements
  const blocked = body.querySelectorAll('script, iframe, object, embed, link, style, meta');
  blocked.forEach((el) => el.remove());

  // Strip inline color/background declarations and event handlers so theme contrast stays crisp
  const allElements = Array.from(body.querySelectorAll('*'));
  for (const el of allElements) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
      } else if (name === 'bgcolor' || name === 'color') {
        el.removeAttribute(attr.name);
      }
    }

    const styleAttr = el.getAttribute('style');
    if (styleAttr) {
      const filtered = styleAttr
        .split(';')
        .map((rule) => rule.trim())
        .filter((rule) => {
          if (!rule) return false;
          const prop = rule.split(':')[0]?.trim().toLowerCase();
          return (
            prop !== 'color' &&
            prop !== 'background' &&
            prop !== 'background-color' &&
            prop !== 'font-size'
          );
        })
        .join('; ');
      if (filtered) el.setAttribute('style', filtered);
      else el.removeAttribute('style');
    }
  }

  // Resolve <img> and SVG <image> sources to local Blob URLs with explicit MIME types
  const imageEls = Array.from(body.querySelectorAll('*')).filter((el) => {
    const ln = el.localName.toLowerCase();
    return ln === 'img' || ln === 'image';
  });
  for (const img of imageEls) {
    const srcAttr = readImageHref(img);
    if (!srcAttr || srcAttr.startsWith('data:') || srcAttr.startsWith('http')) continue;

    const zipPath = resolveZipPath(chapterDir, srcAttr);
    let blobUrl = blobUrlCache.get(zipPath);
    if (!blobUrl) {
      const fileObj = findZipFile(zip, zipPath);
      if (fileObj) {
        const rawBytes = await fileObj.async('uint8array');
        const mime = guessImageMimeType(zipPath);
        const blob = new Blob([rawBytes.buffer as ArrayBuffer], { type: mime });
        blobUrl = URL.createObjectURL(blob);
        blobUrlCache.set(zipPath, blobUrl);
      }
    }
    if (blobUrl) {
      if (img.localName.toLowerCase() === 'img') {
        img.setAttribute('src', blobUrl);
      } else {
        img.setAttribute('href', blobUrl);
        img.setAttribute('xlink:href', blobUrl);
      }
    }
  }

  // Extract a clean chapter heading if present
  const heading = body.querySelector('h1, h2, h3');
  const headingTitle = heading?.textContent?.replace(/\s+/g, ' ').trim() || null;

  return {
    html: body.innerHTML,
    headingTitle,
  };
}

/**
 * Parses an EPUB file (EPUB 2 or EPUB 3) completely client-side using JSZip.
 */
export async function parseEpubBytes(
  bytes: Uint8Array,
  fallbackFileName: string
): Promise<ParsedEpubBook> {
  const zip = await JSZip.loadAsync(bytes);

  // 1. Locate OPF package path from META-INF/container.xml
  const containerFile = findZipFile(zip, 'META-INF/container.xml');
  if (!containerFile) {
    throw new Error('Invalid EPUB: missing META-INF/container.xml.');
  }

  const containerXml = parseXml(await containerFile.async('text'));
  const rootfile = getElementsByLocalName(containerXml, 'rootfile')[0];
  const opfPath = rootfile?.getAttribute('full-path');
  if (!opfPath) {
    throw new Error('Invalid EPUB: could not locate OPF package.');
  }

  const opfFile = findZipFile(zip, opfPath);
  if (!opfFile) {
    throw new Error('Invalid EPUB: OPF package file is missing.');
  }

  const opfDir = dirname(opfPath);
  const opfXml = parseXml(await opfFile.async('text'));

  const titleEl = getElementsByLocalName(opfXml, 'title')[0];
  const authorEl = getElementsByLocalName(opfXml, 'creator')[0];
  const title =
    titleEl?.textContent?.trim() || fallbackFileName.replace(/\.epub$/i, '') || 'Untitled Book';
  const author = authorEl?.textContent?.trim() || '';

  // 2. Build manifest lookup (id -> { href, mediaType })
  const manifest = new Map<string, { href: string; mediaType: string }>();
  for (const item of getElementsByLocalName(opfXml, 'item')) {
    const id = item.getAttribute('id');
    const href = item.getAttribute('href');
    const mediaType = item.getAttribute('media-type') ?? '';
    if (id && href) {
      manifest.set(id, { href, mediaType });
    }
  }

  // 3. Parse optional NCX / Nav TOC labels by resolved path
  const tocLabels = new Map<string, string>();
  for (const [, entry] of manifest) {
    if (
      entry.mediaType === 'application/x-dtbncx+xml' ||
      entry.href.toLowerCase().endsWith('.ncx')
    ) {
      const ncxPath = resolveZipPath(opfDir, entry.href);
      const ncxFile = findZipFile(zip, ncxPath);
      if (ncxFile) {
        const ncxXml = parseXml(await ncxFile.async('text'));
        const ncxDir = dirname(ncxPath);
        for (const navPoint of getElementsByLocalName(ncxXml, 'navPoint')) {
          const textEl = getElementsByLocalName(navPoint, 'text')[0];
          const contentEl = getElementsByLocalName(navPoint, 'content')[0];
          const label = textEl?.textContent?.replace(/\s+/g, ' ').trim();
          const src = contentEl?.getAttribute('src');
          if (label && src) {
            const resolved = resolveZipPath(ncxDir, src);
            if (!tocLabels.has(resolved)) {
              tocLabels.set(resolved, label);
            }
          }
        }
      }
    }
  }

  // 4. Read spine items in reading order
  const spineRefs = getElementsByLocalName(opfXml, 'itemref');
  const blobUrlCache = new Map<string, string>();
  const chapters: EpubChapter[] = [];

  for (const ref of spineRefs) {
    const idref = ref.getAttribute('idref');
    if (!idref) continue;
    const item = manifest.get(idref);
    if (!item) continue;

    const fullPath = resolveZipPath(opfDir, item.href);
    const fileObj = findZipFile(zip, fullPath);
    if (!fileObj) continue;

    const rawHtml = await fileObj.async('text');
    const { html, headingTitle } = await sanitizeChapterHtml(
      rawHtml,
      dirname(fullPath),
      zip,
      blobUrlCache
    );

    // Skip completely empty structural wrapper files
    const strippedText = html.replace(/<[^>]+>/g, '').trim();
    const hasImage = /<img\b|<image\b|<svg\b/i.test(html);
    if (!strippedText && !hasImage) continue;

    const idx = chapters.length + 1;
    const chapterTitle =
      tocLabels.get(fullPath) || headingTitle || `Section ${idx}`;

    chapters.push({
      index: idx,
      id: idref,
      href: fullPath,
      title: chapterTitle,
      html,
    });
  }

  if (chapters.length === 0) {
    throw new Error('Could not extract readable chapters from this EPUB.');
  }

  return {
    title,
    author,
    chapters,
    dispose: () => {
      for (const url of blobUrlCache.values()) {
        URL.revokeObjectURL(url);
      }
      blobUrlCache.clear();
    },
  };
}
