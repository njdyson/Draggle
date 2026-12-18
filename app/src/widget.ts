// Widget panels: a self-contained HTML file run in a sandboxed frame.
//
// The frame has scripts but no same-origin access, so it can't see the page,
// the login token or other panels, and a strict content policy blocks all
// network use. It talks to the board only through window.draggle (the
// bridge below): read and save its own JSON data, hear about changes from
// other devices, and read the board's theme.

import { decryptedView, isEncrypted } from './crypto';
import { toPlain } from './html';
import type { BoardData, Panel } from './types';

export type WidgetTheme = { mode: 'dark' | 'light'; text: string; muted: string; accent: string; line: string; font: string };

export const WIDGET_MAX_DATA_BYTES = 200_000;
export const WIDGET_MAX_HTML_BYTES = 400_000;

// No network, no forms, no plugins. Inline code and data: images only.
export const WIDGET_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

// The frame's sandbox. No allow-same-origin (that would undo the sandbox),
// no popups, no top navigation, no modals (alert would freeze the board).
export const WIDGET_SANDBOX = 'allow-scripts allow-forms';

// Runs before the widget's own scripts. Kept as plain ES5 so any widget works.
const BRIDGE = `(function(){
var init=__INIT__;var dataFns=[],themeFns=[],srcFns=[],timer=null,pending=null;
function setVars(t){var s=document.documentElement.style;s.setProperty('--dg-text',t.text);s.setProperty('--dg-muted',t.muted);s.setProperty('--dg-accent',t.accent);s.setProperty('--dg-line',t.line);s.setProperty('--dg-font',t.font);s.colorScheme=t.mode;}
function flush(){if(timer){clearTimeout(timer);timer=null;}try{parent.postMessage({draggle:'save',data:JSON.parse(JSON.stringify(pending===undefined?null:pending))},'*');}catch(e){console.error('draggle.save: data must be JSON',e);}}
var d={data:init.data,theme:init.theme,edit:init.edit,sources:init.sources||[],
source:function(k){for(var i=0;i<d.sources.length;i++){var s=d.sources[i];if(s.id===k||s.title===k)return s;}return typeof k==='number'?d.sources[k]||null:null;},
onSources:function(fn){if(typeof fn==='function')srcFns.push(fn);},
save:function(v){d.data=v;pending=v;if(timer)clearTimeout(timer);timer=setTimeout(flush,400);},
onData:function(fn){if(typeof fn==='function')dataFns.push(fn);},
onTheme:function(fn){if(typeof fn==='function')themeFns.push(fn);}};
window.addEventListener('message',function(e){if(e.source!==parent)return;var m=e.data||{};
if(m.draggle==='data'){d.data=m.data;for(var i=0;i<dataFns.length;i++){try{dataFns[i](m.data);}catch(x){console.error(x);}}}
else if(m.draggle==='theme'){d.theme=m.theme;setVars(m.theme);for(var j=0;j<themeFns.length;j++){try{themeFns[j](m.theme);}catch(x){console.error(x);}}}
else if(m.draggle==='edit'){d.edit=!!m.edit;}
else if(m.draggle==='sources'){d.sources=m.sources||[];for(var k=0;k<srcFns.length;k++){try{srcFns[k](d.sources);}catch(x){console.error(x);}}}});
window.addEventListener('pagehide',function(){if(timer)flush();});
function mem(){var o={};return{getItem:function(k){return Object.prototype.hasOwnProperty.call(o,k)?o[k]:null;},setItem:function(k,v){o[k]=String(v);},removeItem:function(k){delete o[k];},clear:function(){o={};},key:function(i){return Object.keys(o)[i]||null;},get length(){return Object.keys(o).length;}};}
['localStorage','sessionStorage'].forEach(function(n){try{window[n].length;}catch(e){try{Object.defineProperty(window,n,{value:mem(),configurable:true});}catch(x){}}});
['alert','confirm','prompt'].forEach(function(n){window[n]=function(){console.warn('draggle: '+n+'() is not available in widgets');return n==='confirm'?true:null;};});
window.draggle=d;setVars(init.theme);parent.postMessage({draggle:'ready'},'*');
})();`;

const jsonForScript = (v: unknown) => JSON.stringify(v ?? null).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// The document the frame loads: our head (content policy first, then the
// bridge), then the widget's own markup with its doctype, <html> and <head>
// open tags removed so nothing of it can run before the policy applies.
export function widgetDocument(html: string, init: { data: unknown; theme: WidgetTheme; edit: boolean; sources?: WidgetSource[] }): string {
  const body = html
    .replace(/^\uFEFF/, '')
    .replace(/<!doctype[^>]*>/i, '')
    .replace(/<html\b[^>]*>/i, '')
    .replace(/<head\b[^>]*>/i, '');
  const t = init.theme;
  return (
    '<!DOCTYPE html><html><head>' +
    `<meta http-equiv="Content-Security-Policy" content="${esc(WIDGET_CSP)}">` +
    `<meta name="color-scheme" content="${t.mode}">` +
    '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<style>html,body{background:transparent;color:${esc(t.text)};font-family:${esc(t.font)};}</style>` +
    `<script>${BRIDGE.replace('__INIT__', jsonForScript(init))}</script>` +
    body
  );
}

// The board's colours as the panel shows them.
export function readTheme(el: Element | null): WidgetTheme {
  const mode = document.body.dataset.theme === 'light' ? 'light' : 'dark';
  const cs = el ? getComputedStyle(el) : getComputedStyle(document.body);
  const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  return {
    mode,
    text: cs.color || (mode === 'light' ? '#1c1f24' : '#eceef2'),
    muted: v('--muted', '#8d94a1'),
    accent: v('--accent', '#7aa7ff'),
    line: v('--line', 'rgba(127,127,127,0.25)'),
    font: cs.fontFamily || 'system-ui, sans-serif',
  };
}

export function dataBytes(v: unknown): number {
  return new TextEncoder().encode(JSON.stringify(v ?? null)).length;
}

// Messages from widget frames, routed to the panel that owns the frame.
// Kept at module level so a save sent as a frame closes still lands.
type Handler = { save: (data: unknown) => void; ready: () => void };
const handlers = new Map<Window, Handler>();
let listening = false;

export function registerWidgetFrame(win: Window, h: Handler): () => void {
  if (!listening) {
    listening = true;
    window.addEventListener('message', (e) => {
      const h2 = e.source ? handlers.get(e.source as Window) : undefined;
      const m = e.data as { draggle?: string; data?: unknown } | null;
      if (!h2 || !m || typeof m !== 'object') return;
      if (m.draggle === 'save') h2.save(m.data);
      else if (m.draggle === 'ready') h2.ready();
    });
  }
  handlers.set(win, h);
  return () => setTimeout(() => handlers.get(win) === h && handlers.delete(win), 2000);
}

// A widget's title from its <title>, for imports and AI replies.
export function widgetTitle(html: string): string {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!m) return '';
  const div = document.createElement('div');
  div.innerHTML = m[1];
  return (div.textContent || '').trim().slice(0, 80);
}

export function looksLikeWidget(html: string): boolean {
  return /<(script|div|body|style|svg|canvas|main|section|table|button)\b/i.test(html);
}

export function downloadWidget(title: string, html: string) {
  const blob = new Blob([html], { type: 'text/html' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(title || 'widget').replace(/[^\w\- ]+/g, '').trim() || 'widget'}.html`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function pickHtmlFile(): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.html,.htm,text/html';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      if (f.size > WIDGET_MAX_HTML_BYTES) return resolve('');
      resolve(await f.text());
    };
    input.click();
  });
}

// ---- Linked data -----------------------------------------------------------
// A widget can link to tables and lists on its board. It gets a read-only
// copy of them (draggle.sources) that updates live when they change.

export type WidgetSource =
  | { id: string; title: string; type: 'table'; columns: string[]; rows: string[][]; records: Record<string, string>[] }
  | { id: string; title: string; type: 'list'; style: string; items: { text: string; checked: boolean; date: string; description: string; time: string }[] }
  | { id: string; title: string; type: 'missing' | 'locked' };

const plain = (s: unknown): string => {
  const v = typeof s === 'string' ? s : s == null ? '' : String(s);
  return /[<&]/.test(v) ? toPlain(v) : v.trim();
};

export function canLink(p: Panel): boolean {
  return (p.type === 'table' && Array.isArray(p.columns)) || (p.type === 'list' && Array.isArray(p.todos)) || p.type === 'checklist';
}

// The data for a widget's linked panels, in the order they were linked.
export function widgetSources(board: BoardData | null | undefined, ids: unknown): WidgetSource[] {
  if (!board || !Array.isArray(ids)) return [];
  return ids
    .filter((id): id is string => typeof id === 'string')
    .map((id) => {
      const raw = board.panels[id];
      if (!raw) return { id, title: '', type: 'missing' as const };
      const p = isEncrypted(raw) ? decryptedView(raw) : raw;
      if (!p) return { id, title: raw.title || '', type: 'locked' as const };
      const title = p.title || '';
      if (p.type === 'table' && Array.isArray(p.columns)) {
        const cols = p.columns;
        const names = cols.map((c, i) => c.name || `Column ${i + 1}`);
        const rows = (p.rows || []).map((r) => cols.map((c) => plain(r.cells?.[c.id])));
        const records = rows.map((r) => Object.fromEntries(names.map((n, i) => [n, r[i]])));
        return { id, title, type: 'table' as const, columns: names, rows, records };
      }
      if (Array.isArray(p.todos)) {
        const style = typeof p.style === 'string' ? p.style : p.type === 'checklist' ? 'checklist' : 'bullets';
        const items = p.todos.map((t) => ({ text: plain(t.text), checked: !!t.checked, date: t.date || '', description: plain(t.description), time: t.time || '' }));
        return { id, title, type: 'list' as const, style, items };
      }
      return { id, title, type: 'missing' as const };
    });
}

// What the AI is told about linked panels: their shape and a sample.
export function sourcesForAi(sources: WidgetSource[]): string {
  return JSON.stringify(
    sources.map((s, index) => {
      if (s.type === 'table') return { index, id: s.id, title: s.title, type: s.type, columns: s.columns, rowCount: s.rows.length, sampleRecords: s.records.slice(0, 15) };
      if (s.type === 'list') return { index, id: s.id, title: s.title, type: s.type, style: s.style, itemCount: s.items.length, sampleItems: s.items.slice(0, 15) };
      return { index, id: s.id, title: s.title, type: s.type };
    }),
  );
}
