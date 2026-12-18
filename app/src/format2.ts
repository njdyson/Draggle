// Board format 2: the shapes the new app stores once a board is upgraded.
//
//  - Checklist, List and Process become one List panel with a style:
//    checklist, bullets, numbers or process. Items keep the old `todos`
//    field (so moving items between lists works for every style).
//  - Notes are saved as an editor document (`doc`) instead of HTML.
//  - Tables are saved as `columns` and `rows` instead of HTML.
//
// Old shapes still render (see BODIES), so a board can hold both while it
// is being upgraded, and anything old that arrives later (shelf entries,
// templates, archive, imports) is converted when it lands on a format 2
// board.
import { generateJSON, type JSONContent } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import type { BoardData, Panel, ShelfEntry, Subtask, Todo } from './types';
import { clean, escapeText } from './html';
import { getLayout, newId, stripMeta } from './board';
import { entryToPanel } from './legacy';

export const FORMAT = 2;
export type ListStyle = 'checklist' | 'bullets' | 'numbers' | 'process';
export const LIST_STYLES: { style: ListStyle; label: string }[] = [
  { style: 'checklist', label: 'Checklist' },
  { style: 'bullets', label: 'Bullets' },
  { style: 'numbers', label: 'Numbers' },
  { style: 'process', label: 'Process' },
];
export type Column = { id: string; name: string };
export type Row = { id: string; cells: Record<string, string> };

export const NOTE_EXTENSIONS = [
  StarterKit.configure({
    heading: { levels: [2, 3] },
    link: { openOnClick: false, autolink: true, protocols: ['http', 'https', 'mailto', 'tel'] },
  }),
];

export function boardFormat(board: BoardData | null | undefined): number {
  return Number((board?.settings as { format?: number } | undefined)?.format) || 1;
}

export function isV2(p: Panel): boolean {
  if (p.type === 'list') return typeof p.style === 'string';
  if (p.type === 'note') return !!p.doc && typeof p.doc === 'object';
  if (p.type === 'table') return Array.isArray(p.columns);
  if (p.type === 'checklist' || p.type === 'process') return false;
  return true; // other types did not change
}

// "13-06-2026" (old app) becomes "2026-06-13"; ISO dates stay as they are.
export function isoDate(s: string | undefined | null): string {
  const v = String(s || '').trim();
  if (!v) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const m = v.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return v;
}

function plainToHtml(s: string | undefined): string {
  return escapeText(String(s || ''));
}

function subOf(s: Subtask): Subtask {
  return { id: s.id || newId('subtask'), text: s.text || '', checked: !!s.checked, date: isoDate(s.date || s.dueDate), description: s.description || '' };
}

function todoOf(t: Todo): Todo {
  const subs = Array.isArray(t.subtasks) ? t.subtasks.map(subOf) : [];
  return { id: t.id || newId('todo'), text: t.text || '', checked: !!t.checked, date: isoDate(t.date), description: t.description || '', time: t.time || '', subtasks: subs };
}

function withoutKeys(p: Panel, keys: string[]): Panel {
  const out = { ...p };
  for (const k of keys) delete (out as Record<string, unknown>)[k];
  return out;
}

export function upgradeList(p: Panel): Panel {
  if (p.type === 'process') {
    const steps = Array.isArray(p.steps) ? p.steps : [];
    return {
      ...withoutKeys(p, ['steps']),
      type: 'list',
      style: 'process',
      showNumbers: p.showNumbers !== false,
      // Process steps were plain text; list items are HTML.
      todos: steps.map((s) => ({ id: s.id || newId('step'), text: plainToHtml(s.text), checked: false, date: '', description: s.description || '', time: s.time || '', subtasks: [] })),
    };
  }
  const style: ListStyle = p.type === 'checklist' ? 'checklist' : p.listStyle === 'unordered' ? 'bullets' : 'numbers';
  return {
    ...withoutKeys(p, ['listStyle', 'showNumbers']),
    type: 'list',
    style,
    todos: (Array.isArray(p.todos) ? p.todos : []).map(todoOf),
  };
}

export function htmlToDoc(html: string | undefined): JSONContent {
  const safe = clean(html || '');
  if (!safe.trim()) return { type: 'doc', content: [{ type: 'paragraph' }] };
  return generateJSON(safe, NOTE_EXTENSIONS);
}

export function upgradeNote(p: Panel): Panel {
  return { ...withoutKeys(p, ['content']), type: 'note', doc: htmlToDoc(p.content) };
}

export function htmlToTable(html: string | undefined): { columns: Column[]; rows: Row[] } {
  const holder = document.createElement('div');
  const body = clean(html || '');
  holder.innerHTML = /^\s*<table\b/i.test(body) ? body : `<table>${body}</table>`;
  const trs = [...holder.querySelectorAll('tr')];
  const width = Math.max(1, ...trs.map((tr) => tr.cells.length));
  const columns: Column[] = Array.from({ length: width }, () => ({ id: newId('col'), name: '' }));
  let dataRows = trs;
  if (trs[0] && [...trs[0].cells].every((c) => c.tagName === 'TH')) {
    [...trs[0].cells].forEach((c, i) => (columns[i].name = (c.textContent || '').trim()));
    dataRows = trs.slice(1);
  }
  const rows: Row[] = dataRows.map((tr) => {
    const cells: Record<string, string> = {};
    [...tr.cells].forEach((c, i) => {
      const v = (c.textContent || '').replace(/\u00a0/g, ' ').trim();
      if (v) cells[columns[i].id] = v;
    });
    return { id: newId('row'), cells };
  });
  if (rows.length === 0) rows.push({ id: newId('row'), cells: {} });
  return { columns, rows };
}

export function upgradeTable(p: Panel): Panel {
  return { ...withoutKeys(p, ['content']), type: 'table', ...htmlToTable(p.content) };
}

function upgradeShelfEntry(e: ShelfEntry): ShelfEntry {
  const panel = entryToPanel(e);
  if (!panel) return e;
  const item = upgradePanel(stripMeta(panel));
  const l = e.panel?.layout ?? (panel.layoutDesktop ? getLayout(panel) : null);
  return { kind: 'panel', title: e.title || item.title || '', panel: { id: item.id, type: item.type, title: item.title || '', layout: l, item } };
}

// Converts one panel (and anything kept on a shelf) to format 2. Panels
// already in format 2, and types that did not change, come back as they are.
export function upgradePanel(p: Panel): Panel {
  if (p.type === 'shelf') return { ...p, items: (Array.isArray(p.items) ? p.items : []).map(upgradeShelfEntry) };
  if (isV2(p) || p.enc) return p; // encrypted content is already format 2
  if (p.type === 'checklist' || p.type === 'list' || p.type === 'process') return upgradeList(p);
  if (p.type === 'note') return upgradeNote(p);
  if (p.type === 'table') return upgradeTable(p);
  return p;
}

// Brings a panel to the board's format before it is added to the board.
export function forBoard(p: Panel, board: BoardData | null | undefined): Panel {
  return boardFormat(board) >= FORMAT ? upgradePanel(p) : p;
}

// Plain text of a note document (for copy, search and the mobile list).
export function docText(doc: JSONContent | undefined): string {
  if (!doc) return '';
  const parts: string[] = [];
  const walk = (n: JSONContent) => {
    if (n.text) parts.push(n.text);
    (n.content || []).forEach(walk);
    if (n.type === 'paragraph' || n.type === 'heading' || n.type === 'listItem') parts.push(' ');
  };
  walk(doc);
  return parts.join('').replace(/\s+/g, ' ').trim();
}

// The fields that turn panel `p` into `u` through update_content: changed
// fields, and null for fields that go away. Null when nothing changes.
export function upgradeFields(p: Panel, u: Panel): Partial<Panel> | null {
  const out: Record<string, unknown> = {};
  const skip = new Set(['id', 'layoutDesktop', 'layoutMobile', 'location', 'size', 'zIndex', 'layout']);
  for (const k of new Set([...Object.keys(p), ...Object.keys(u)])) {
    if (skip.has(k) || k.startsWith('_')) continue;
    const a = (p as Record<string, unknown>)[k];
    const b = (u as Record<string, unknown>)[k];
    if (b === undefined) {
      if (a !== undefined) out[k] = null;
    } else if (JSON.stringify(a) !== JSON.stringify(b)) out[k] = b;
  }
  return Object.keys(out).length ? (out as Partial<Panel>) : null;
}

