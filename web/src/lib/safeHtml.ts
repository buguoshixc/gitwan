import DOMPurify from 'dompurify';

const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpe?g|gif|webp|avif);base64,/i;

function isLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '0.0.0.0' ||
    lower.endsWith('.local')
  ) {
    return true;
  }
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(lower)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(lower)) return true;
  const m172 = lower.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function isSafeHttpUrl(
  raw: string | null | undefined,
  opts?: { allowLocalHttp?: boolean },
): boolean {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') return true;
    if (parsed.protocol === 'http:') {
      if (opts?.allowLocalHttp === undefined) return true;
      if (opts.allowLocalHttp === false) return false;
      return isLocalHostname(parsed.hostname);
    }
    return false;
  } catch {
    return false;
  }
}

export function isSafeImageDataUrl(raw: string | null | undefined): boolean {
  const trimmed = (raw ?? '').trim();
  return SAFE_DATA_IMAGE_RE.test(trimmed);
}

export function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const FORBID_TAGS = [
  'style',
  'form',
  'input',
  'textarea',
  'select',
  'option',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'base',
  'meta',
  'link',
];

const FORBID_ATTR = ['style', 'data-copy-code'];

let hookRegistered = false;

function ensureSanitizeHook(): void {
  if (hookRegistered) return;
  hookRegistered = true;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (!('tagName' in node)) return;
    const tag = node.tagName;
    if (tag === 'A') {
      const href = (node.getAttribute('href') ?? '').trim();
      if (href.startsWith('#')) {
        node.setAttribute('href', href);
        node.removeAttribute('target');
        node.removeAttribute('rel');
      } else if (isSafeHttpUrl(href)) {
        node.setAttribute('href', href);
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      } else {
        node.removeAttribute('href');
        node.removeAttribute('target');
        node.removeAttribute('rel');
      }
    } else if (tag === 'IMG') {
      const src = (node.getAttribute('src') ?? '').trim();
      if (isSafeHttpUrl(src) || isSafeImageDataUrl(src)) {
        node.setAttribute('src', src);
        if (!node.getAttribute('loading')) {
          node.setAttribute('loading', 'lazy');
        }
        if (!node.getAttribute('decoding')) {
          node.setAttribute('decoding', 'async');
        }
      } else {
        node.removeAttribute('src');
      }
    }
  });
}

export function sanitizeRichHtml(dirtyHtml: string): string {
  ensureSanitizeHook();
  return DOMPurify.sanitize(dirtyHtml, {
    FORBID_TAGS,
    FORBID_ATTR,
    ADD_ATTR: ['target', 'rel', 'id', 'align', 'loading', 'decoding', 'data-gw-heading-index'],
  });
}
