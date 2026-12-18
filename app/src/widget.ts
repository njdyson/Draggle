// Widget panels: a self-contained HTML file run in a sandboxed frame.
//
// The frame has scripts but no same-origin access, so it can't see the page,
// the login token or other panels, and a strict content policy blocks all
// network use. It talks to the board only through window.draggle (the
// bridge below): read and save its own JSON data, hear about changes from
// other devices, and read the board's theme.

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
var init=__INIT__;var dataFns=[],themeFns=[],timer=null,pending=null;
function setVars(t){var s=document.documentElement.style;s.setProperty('--dg-text',t.text);s.setProperty('--dg-muted',t.muted);s.setProperty('--dg-accent',t.accent);s.setProperty('--dg-line',t.line);s.setProperty('--dg-font',t.font);s.colorScheme=t.mode;}
function flush(){if(timer){clearTimeout(timer);timer=null;}try{parent.postMessage({draggle:'save',data:JSON.parse(JSON.stringify(pending===undefined?null:pending))},'*');}catch(e){console.error('draggle.save: data must be JSON',e);}}
var d={data:init.data,theme:init.theme,edit:init.edit,
save:function(v){d.data=v;pending=v;if(timer)clearTimeout(timer);timer=setTimeout(flush,400);},
onData:function(fn){if(typeof fn==='function')dataFns.push(fn);},
onTheme:function(fn){if(typeof fn==='function')themeFns.push(fn);}};
window.addEventListener('message',function(e){if(e.source!==parent)return;var m=e.data||{};
if(m.draggle==='data'){d.data=m.data;for(var i=0;i<dataFns.length;i++){try{dataFns[i](m.data);}catch(x){console.error(x);}}}
else if(m.draggle==='theme'){d.theme=m.theme;setVars(m.theme);for(var j=0;j<themeFns.length;j++){try{themeFns[j](m.theme);}catch(x){console.error(x);}}}
else if(m.draggle==='edit'){d.edit=!!m.edit;}});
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
export function widgetDocument(html: string, init: { data: unknown; theme: WidgetTheme; edit: boolean }): string {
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
