import type { JSONContent } from '@tiptap/core';

function literal(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\*_{}\[\]()#+.!|~\x60-]/g, '\\$&');
}

const tick = String.fromCharCode(96);
function fence(text: string, minimum: number): string {
  const longest = Math.max(0, ...(text.match(/\x60+/g) || []).map((m) => m.length));
  return tick.repeat(Math.max(minimum, longest + 1));
}

function linkTarget(value: unknown): string | null {
  if (typeof value !== 'string' || !/^(https?:|mailto:|tel:)/i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.href.replace(/[()<>\s]/g, (c) => encodeURIComponent(c).replace('(', '%28').replace(')', '%29'));
  } catch {
    return null;
  }
}

function inline(node: JSONContent): string {
  if (node.type === 'hardBreak') return '  \n';
  if (typeof node.text !== 'string') return (node.content || []).map(inline).join('');
  const raw = node.text;
  let rendered = literal(raw);
  // Code is plain literal text; other marks around code stay outside its fence.
  if (node.marks?.some((m) => m.type === 'code')) {
    const delimiter = fence(raw, 1);
    const pad = raw.startsWith(tick) || raw.endsWith(tick) || raw.startsWith(' ') || raw.endsWith(' ') ? ' ' : '';
    rendered = delimiter + pad + raw + pad + delimiter;
  }
  const [, leading, middle, trailing] = /^(\s*)(.*?)(\s*)$/s.exec(rendered) || [];
  if (!middle) return rendered;
  rendered = middle;
  for (const mark of node.marks || []) {
    if (mark.type === 'bold') rendered = '**' + rendered + '**';
    if (mark.type === 'italic') rendered = '*' + rendered + '*';
    if (mark.type === 'strike') rendered = '~~' + rendered + '~~';
    if (mark.type === 'link') {
      const url = linkTarget(mark.attrs?.href);
      if (url) rendered = '[' + rendered + '](' + url + ')';
    }
  }
  return (leading || '') + rendered + (trailing || '');
}

function block(node: JSONContent): string {
  const items = node.content || [];
  switch (node.type) {
    case 'doc':
      return items.map(block).join('\n\n');
    case 'paragraph':
      return items.map(inline).join('');
    case 'heading': {
      const level = node.attrs?.level === 2 ? 2 : 3;
      return '#'.repeat(level) + ' ' + items.map(inline).join('');
    }
    case 'blockquote':
      return items.map(block).join('\n\n').split('\n').map((line) => '> ' + line).join('\n');
    case 'bulletList':
    case 'orderedList': {
      const rawStart = Number(node.attrs?.start || 1);
      const start = Number.isSafeInteger(rawStart) && rawStart > 0 ? rawStart : 1;
      return items.map((item, i) => {
        const marker = node.type === 'orderedList' ? (start + i) + '. ' : '- ';
        return (item.content || []).map(block).join('\n\n').split('\n')
          .map((line, j) => (j === 0 ? marker : ' '.repeat(marker.length)) + line).join('\n');
      }).join('\n');
    }
    case 'codeBlock': {
      const code = items.map((item) => item.text || '').join('');
      const delimiter = fence(code, 3);
      return delimiter + '\n' + code + '\n' + delimiter;
    }
    case 'horizontalRule':
      return '---';
    default:
      return items.length ? items.map(block).join('\n\n') : inline(node);
  }
}

export function noteToMarkdown(doc: JSONContent): string {
  return block(doc).trim();
}
