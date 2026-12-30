import DOMPurify from 'dompurify';
import { escapeHtmlAttr, isSafeHttpUrl, isSafeImageDataUrl } from './urlSafety';

export { escapeHtmlAttr, isSafeHttpUrl, isSafeImageDataUrl };

const FORBID_TAGS = [
  'style',
  'button',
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
