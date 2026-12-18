import DOMPurify from 'dompurify';

// Every stored HTML fragment passes through here before it is shown.
const OPTS = { ADD_ATTR: ['contenteditable', 'tabindex', 'spellcheck', 'target'], FORBID_TAGS: ['style'] };

export function clean(html: string | undefined | null): string {
  if (!html) return '';
  const value = String(html);
  // Plain text is escaped, but HTML entities saved by the old app
  // (such as &nbsp; or &amp;) are kept as entities, not shown literally.
  if (!/<[a-z!/]/i.test(value)) return /&(#\d+|#x[0-9a-f]+|[a-z]+\d*);/i.test(value) ? (DOMPurify.sanitize(value, OPTS) as string) : escapeText(value);
  // Table rows parsed on their own lose their <tr>/<td> tags.
  if (/^\s*<(tbody|thead|tfoot|tr|td|th|colgroup|col|caption)\b/i.test(value)) {
    const frag = DOMPurify.sanitize(`<table>${value}</table>`, { ...OPTS, RETURN_DOM_FRAGMENT: true });
    return frag?.querySelector('table')?.innerHTML || '';
  }
  return DOMPurify.sanitize(value, OPTS) as string;
}

export function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function toPlain(html: string | undefined | null): string {
  if (!html) return '';
  const d = document.createElement('div');
  d.innerHTML = clean(html);
  return (d.textContent || '').replace(/\s+/g, ' ').trim();
}

export function safeUrl(url: string | undefined | null): string {
  const u = String(url || '').trim();
  if (!u) return '';
  if (/^(https?:|mailto:|tel:|\/|#)/i.test(u)) return u;
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return ''; // javascript:, data: and friends
  return `https://${u}`;
}
