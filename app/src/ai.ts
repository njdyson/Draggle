// AI writing: talks to ai.php, gathers context from the board and turns a
// reply into panel content. Provider keys live on the server, never here.
import { create } from 'zustand';
import DOMPurify from 'dompurify';
import { generateJSON, type JSONContent } from '@tiptap/core';
import { getToken } from './api';
import { escapeText } from './html';
import { getLayout, maxZ, newId } from './board';
import { NOTE_EXTENSIONS } from './format2';
import { entryToPanel } from './legacy';
import { decryptedView, isEncrypted } from './crypto';
import type { BoardData, Panel, QA, Todo } from './types';

const API = import.meta.env.VITE_API_BASE ?? '/';

export type AiProvider = 'google' | 'xai';
export type AiModel = { id: string; label: string };
export type AiStatus = {
  configured: boolean;
  providers: Partial<Record<AiProvider, { label: string; set: boolean; last4: string | null; models: AiModel[]; imageModels?: AiModel[] }>>;
  writing: string | null;
  image?: string | null;
  widget?: string | null;
};
export type AiKind = 'list' | 'note' | 'qna';
export type AiTextKind = AiKind | 'continue' | 'rewrite';
export type AiImageReply = { image: { mime: string; data: string }; provider: AiProvider; model: string };
export type AiResult = { title: string; items?: { text?: string; description?: string; question?: string; answer?: string }[]; html?: string };
export type AiWidgetReply = { html: string; title: string; provider: AiProvider; model: string; usage: { input: number; output: number }; ms?: number };
// A widget being built, or built, on the server.
export type WidgetJob = { id: string; boardId: string; panelId: string; status: 'running' | 'done' | 'error'; prompt: string; linked: string[]; model: string; error: string | null; seconds: number };
export type AiReply = { result: AiResult; provider: AiProvider; model: string; usage: { input: number; output: number } };

export class AiError extends Error {
  constructor(message: string, public needsKey = false) {
    super(message);
  }
}

async function call<T>(action: string, body?: unknown, query = ''): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
    headers['X-Auth-Token'] = token;
  }
  let res: Response;
  try {
    res = await fetch(`${API}ai.php?action=${action}${query}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    throw new AiError('Could not reach Draggle. Check your connection.');
  }
  const json = (await res.json().catch(() => ({}))) as T & { error?: string; needsKey?: boolean };
  if (!res.ok) {
    if (res.status === 504 || (res.status === 500 && !json.error)) throw new AiError('The request took too long for the server. Try a shorter request or less context.');
    throw new AiError(json.error || `AI request failed (${res.status})`, !!json.needsKey);
  }
  return json;
}

// The AI status for the signed-in user, loaded once and refreshed after changes.
export const useAi = create<{ status: AiStatus | null; load: () => Promise<void>; set: (s: AiStatus) => void }>((set) => ({
  status: null,
  load: async () => {
    try {
      set({ status: await call<AiStatus>('status') });
    } catch {
      set({ status: { configured: false, providers: {}, writing: null } });
    }
  },
  set: (status) => set({ status }),
}));

export const aiApi = {
  saveKey: (provider: AiProvider, key: string) => call<AiStatus>('save_key', { provider, key }),
  removeKey: (provider: AiProvider) => call<AiStatus>('remove_key', { provider }),
  saveSettings: (s: { writing?: string; image?: string; widget?: string }) => call<AiStatus>('save_settings', s),
  generate: (req: {
    kind: AiTextKind;
    prompt: string;
    brief?: string;
    context?: { title: string; text: string }[];
    current?: string;
    before?: string;
    after?: string;
    selection?: string;
  }) => call<AiReply>('generate', req),
  image: (req: { prompt: string; aspect: string; brief?: string; source?: { mime: string; data: string } }) => call<AiImageReply>('image', req),
  widgetStart: (req: {
    boardId: string;
    panelId: string;
    linked: string[];
    prompt: string;
    brief?: string;
    context?: { title: string; text: string }[];
    current?: string;
    data?: unknown;
    sources?: string;
  }) => call<{ job: WidgetJob }>('widget_start', req),
  widgetJobs: () => call<{ jobs: WidgetJob[] }>('jobs'),
  widgetResult: (id: string) => call<{ job: WidgetJob; result: AiWidgetReply | null }>('job', undefined, `&id=${encodeURIComponent(id)}`),
  widgetRemove: (id: string) => call<{ ok: boolean }>('job_remove', { id }),
};

export function hasKey(s: AiStatus | null): boolean {
  return !!s && Object.values(s.providers).some((p) => p?.set);
}

export function hasImageModel(s: AiStatus | null): boolean {
  return !!s && Object.values(s.providers).some((p) => p?.set && (p.imageModels || []).length > 0);
}

export function modelLabel(s: AiStatus | null, job: 'writing' | 'image' | 'widget' = 'writing'): string {
  const choice = job === 'image' ? s?.image : job === 'widget' ? s?.widget : s?.writing;
  if (!s || !choice) return '';
  const [p, m] = choice.split(/:(.*)/s);
  const prov = s.providers[p as AiProvider];
  const found = (job === 'image' ? prov?.imageModels || [] : prov?.models || []).find((x) => x.id === m);
  return `${found?.label || m}${prov ? ` (${prov.label})` : ''}`;
}

// What AI can do for a panel: write it (list, note, Q&A) or make its image.
export function aiTargetOf(p: Panel): AiKind | 'image' | 'widget' | null {
  if (p.type === 'image') return 'image';
  if (p.type === 'widget') return 'widget';
  return aiKindOf(p);
}

// Which panels can be filled in by AI. Only the current (format 2) shapes.
export function aiKindOf(p: Panel): AiKind | null {
  if (p.type === 'list' && typeof p.style === 'string') return 'list';
  if (p.type === 'note' && p.doc && typeof p.doc === 'object') return 'note';
  if (p.type === 'qna') return 'qna';
  return null;
}

// ---- Context ---------------------------------------------------------------

export type ContextSource = { id: string; title: string; kind: 'shelf' | 'panel'; text: string; disabled?: string; count?: number };

// Shelves and panels on the board that can be sent as context. A panel that
// is encrypted and locked can't be read, so it is offered but disabled.
// Encrypted entries inside shelves are always left out.
export function contextSources(board: BoardData, targetId: string, panelText: (p: Panel) => string): ContextSource[] {
  const out: ContextSource[] = [];
  for (const id of board.order) {
    const p = board.panels[id];
    if (!p || p.id === targetId || p.type === 'area') continue;
    if (p.type === 'shelf') {
      const entries = (p.items || []).map(entryToPanel).filter((x): x is Panel => !!x && !isEncrypted(x));
      const text = entries.map((e) => `## ${e.title || 'Untitled'}\n${bodyText(e, panelText)}`).join('\n\n');
      out.push({ id: p.id, title: p.title || 'Shelf', kind: 'shelf', text, count: entries.length, disabled: entries.length ? undefined : 'empty' });
      continue;
    }
    if (p.type === 'image') continue;
    if (isEncrypted(p) && !decryptedView(p)) {
      out.push({ id: p.id, title: p.title || 'Untitled', kind: 'panel', text: '', disabled: 'encrypted and locked' });
      continue;
    }
    out.push({ id: p.id, title: p.title || 'Untitled', kind: 'panel', text: bodyText(p, panelText) });
  }
  return out;
}

// panelText puts the title on the first line; context carries the title separately.
export function bodyText(p: Panel, panelText: (p: Panel) => string): string {
  const lines = panelText(p).split('\n');
  if (p.title && lines[0] === p.title) lines.shift();
  return lines.join('\n').trim();
}

export function approxTokens(chars: number): number {
  return Math.round(chars / 4);
}

// ---- Applying a reply ------------------------------------------------------

const NOTE_TAGS = ['p', 'h2', 'h3', 'ul', 'ol', 'li', 'strong', 'em', 'b', 'i', 'a', 'br', 'blockquote'];

export function noteHtml(html: string): string {
  // h1 would be dropped by the editor, so it becomes h2.
  const lifted = html.replace(/<(\/?)h1\b/gi, '<$1h2').replace(/<(\/?)h[4-6]\b/gi, '<$1h3');
  return DOMPurify.sanitize(lifted, { ALLOWED_TAGS: NOTE_TAGS, ALLOWED_ATTR: ['href'] }) as string;
}

export function noteDoc(html: string): JSONContent {
  return generateJSON(noteHtml(html) || '<p></p>', NOTE_EXTENSIONS) as JSONContent;
}

export function resultTodos(r: AiResult): Todo[] {
  return (r.items || [])
    .filter((i) => i.text)
    .map((i) => ({ id: newId('todo'), text: escapeText(i.text || ''), checked: false, date: '', description: i.description || '', subtasks: [] }));
}

export function resultQa(r: AiResult): QA[] {
  return (r.items || []).filter((i) => i.question).map((i) => ({ id: newId('qa'), question: i.question || '', answer: i.answer || '' }));
}

export type ApplyMode = 'replace' | 'append' | 'new';

// The fields to write into the panel for a reply (replace or append).
export function contentFor(kind: AiKind, panel: Panel, r: AiResult, mode: 'replace' | 'append'): Partial<Panel> {
  if (kind === 'list') {
    const items = resultTodos(r);
    return { todos: mode === 'append' ? [...(panel.todos || []), ...items] : items };
  }
  if (kind === 'qna') {
    const items = resultQa(r);
    return { qa: mode === 'append' ? [...(panel.qa || []), ...items] : items };
  }
  const doc = noteDoc(r.html || '');
  if (mode === 'append' && panel.doc && Array.isArray(panel.doc.content)) {
    const existing = panel.doc.content.filter((n, i, all) => !(i === all.length - 1 && n.type === 'paragraph' && !n.content));
    return { doc: { type: 'doc', content: [...existing, ...(doc.content || [])] } };
  }
  return { doc };
}

// The fields of the panel before a change, for Undo.
export function previousContent(kind: AiKind, panel: Panel): Partial<Panel> {
  if (kind === 'list') return { todos: panel.todos || [] };
  if (kind === 'qna') return { qa: panel.qa || [] };
  return { doc: panel.doc };
}

// A new panel of the same kind beside the source panel.
export function newPanelFor(kind: AiKind, source: Panel, board: BoardData, r: AiResult): Panel {
  const l = getLayout(source);
  const layoutDesktop = { left: l.left + l.width + 24, top: l.top, width: l.width, height: l.height, zIndex: maxZ(board) + 1 };
  const title = r.title || source.title || 'AI draft';
  if (kind === 'list') return { id: newId('list'), type: 'list', title, panelBg: '', style: source.style || 'checklist', todos: resultTodos(r), layoutDesktop };
  if (kind === 'qna') return { id: newId('qna'), type: 'qna', title, panelBg: '', qa: resultQa(r), layoutDesktop };
  return { id: newId('note'), type: 'note', title, panelBg: '', doc: noteDoc(r.html || ''), layoutDesktop };
}

// ---- Images ----------------------------------------------------------------

export const ASPECTS: { value: string; label: string }[] = [
  { value: '1:1', label: 'Square' },
  { value: '4:3', label: 'Landscape' },
  { value: '16:9', label: 'Wide' },
  { value: '3:4', label: 'Portrait' },
  { value: '9:16', label: 'Tall' },
];

export function base64ToFile(data: string, mime: string, name: string): File {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], name, { type: mime });
}

// The panel's current image, scaled down and re-encoded, to send for editing.
// Only images Draggle can read (its own uploads) work; other sites block it.
export async function imageForEditing(url: string, maxSide = 1536): Promise<{ mime: string; data: string }> {
  let blob: Blob;
  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error();
    blob = await res.blob();
  } catch {
    throw new Error('That image could not be read for editing. Only images uploaded to Draggle can be edited.');
  }
  const bitmap = await createImageBitmap(blob).catch(() => null);
  if (!bitmap) throw new Error('That image could not be read for editing.');
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
  return { mime: 'image/jpeg', data: dataUrl.slice(dataUrl.indexOf(',') + 1) };
}
