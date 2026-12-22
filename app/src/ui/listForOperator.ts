import type { Panel, Subtask, Todo } from '../types';
import { isoDate, upgradePanel, type ListStyle } from '../format2';
import { clean, safeUrl } from '../html';

// A list as Operator takes it: the shape lists are saved in here (format 2),
// with the text as plain text and without ids or display settings.
export type OperatorItem = { text: string; checked: boolean; date: string; description: string; time?: string; subtasks?: OperatorItem[] };
export type OperatorList = { style: ListStyle; showNumbers: boolean; items: OperatorItem[] };

// Item text is HTML here and plain in Operator, so a link's address goes
// after its words.
function plainText(html: string | undefined): string {
  const holder = document.createElement('div');
  holder.innerHTML = clean(html);
  for (const br of holder.querySelectorAll('br')) br.replaceWith(' ');
  for (const a of holder.querySelectorAll('a[href]')) {
    const url = safeUrl(a.getAttribute('href'));
    const words = (a.textContent || '').trim();
    if (/^(https?:|mailto:|tel:)/i.test(url) && !url.replace(/^(mailto|tel):/i, '').includes(words)) a.append(` (${url})`);
    else if (/^https?:/i.test(url)) a.textContent = url;
  }
  return (holder.textContent || '').replace(/\s+/g, ' ').trim();
}

function itemOf(t: Todo | Subtask): OperatorItem {
  return { text: plainText(t.text), checked: !!t.checked, date: isoDate(t.date), description: (t.description || '').trim() };
}

export function listForOperator(panel: Panel): OperatorList {
  const list = upgradePanel(panel);
  const items = (Array.isArray(list.todos) ? list.todos : []).map((t) => ({
    ...itemOf(t),
    time: (t.time || '').trim(),
    subtasks: (Array.isArray(t.subtasks) ? t.subtasks : []).map(itemOf).filter((s) => s.text),
  }));
  return {
    style: (list.style as ListStyle) || 'checklist',
    showNumbers: list.showNumbers !== false,
    // Operator has no items without text: drop blank rows, but not what is under one.
    items: items.filter((i) => i.text || i.description || i.subtasks.length).map((i) => ({ ...i, text: i.text || 'Untitled' })),
  };
}
