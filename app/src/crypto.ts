// Per-panel encryption. Runs entirely in the browser: the server, the
// database and backups only ever hold ciphertext in panel.enc.
//
// A panel's content fields (everything except its id, type, title, colour,
// layout and sync metadata) are JSON-encoded and sealed with AES-GCM. The
// key comes from the passphrase with PBKDF2-SHA256 and a random salt stored
// next to the ciphertext. One passphrase covers every encrypted panel; it is
// kept in memory only, so a reload or a closed tab locks the panels again.
// A forgotten passphrase cannot be recovered.

import { create } from 'zustand';
import type { Panel } from './types';

export type Enc = {
  v: 1;
  kdf: 'PBKDF2-SHA256';
  iter: number;
  salt: string; // base64
  iv: string; // base64
  ct: string; // base64 AES-GCM ciphertext + tag
};

export const ITERATIONS = 310000;

// Fields that stay readable so the panel can be drawn, moved and synced.
const PLAIN_KEYS = new Set(['id', 'type', 'title', 'panelBg', 'contentLocked', 'lastShelfId', 'layoutDesktop', 'layoutMobile', 'location', 'size', 'zIndex', 'enc']);

export function isPlainKey(k: string): boolean {
  return PLAIN_KEYS.has(k) || k.startsWith('_');
}

export function isEncrypted(p: Panel | null | undefined): p is Panel & { enc: Enc } {
  const e = p?.enc as Enc | undefined;
  return !!e && typeof e === 'object' && typeof e.ct === 'string';
}

// The content part of a panel, which is what gets encrypted.
export function contentOf(p: Panel): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) if (!isPlainKey(k) && v !== undefined) out[k] = v;
  return out;
}

const b64 = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

const keyCache = new Map<string, Promise<CryptoKey>>();

function deriveKey(passphrase: string, salt: string, iter: number): Promise<CryptoKey> {
  const id = `${iter}:${salt}:${passphrase}`;
  let k = keyCache.get(id);
  if (!k) {
    k = (async () => {
      const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
      return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(salt), iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    })();
    k.catch(() => keyCache.delete(id));
    keyCache.set(id, k);
  }
  return k;
}

export async function encryptContent(content: Record<string, unknown>, passphrase: string, salt?: string): Promise<Enc> {
  const s = salt || b64(crypto.getRandomValues(new Uint8Array(16)));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, s, ITERATIONS);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(content)));
  return { v: 1, kdf: 'PBKDF2-SHA256', iter: ITERATIONS, salt: s, iv: b64(iv), ct: b64(ct) };
}

// Throws if the passphrase is wrong (AES-GCM checks integrity).
export async function decryptContent(enc: Enc, passphrase: string): Promise<Record<string, unknown>> {
  const key = await deriveKey(passphrase, enc.salt, enc.iter || ITERATIONS);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(enc.iv) }, key, unb64(enc.ct));
  return JSON.parse(new TextDecoder().decode(pt)) as Record<string, unknown>;
}

// ---- Session state: the passphrase and the decrypted panels ----

type Entry = { ct: string; content: Record<string, unknown> | null; failed?: boolean; pending: number };

type CryptState = {
  passphrase: string | null;
  salt: string | null; // reused for new panels so one key derivation covers them
  entries: Record<string, Entry>; // by panel id
};

export const useCrypt = create<CryptState>(() => ({ passphrase: null, salt: null, entries: {} }));

function setEntry(id: string, e: Entry | null) {
  useCrypt.setState((s) => {
    const entries = { ...s.entries };
    if (e) entries[id] = e;
    else delete entries[id];
    return { entries };
  });
}

export function lockAll() {
  keyCache.clear();
  useCrypt.setState({ passphrase: null, salt: null, entries: {} });
}

// Checks the passphrase against an encrypted panel and, if it opens it,
// keeps it for this tab.
export async function unlockWith(passphrase: string, sample?: Enc): Promise<boolean> {
  if (sample) {
    try {
      await decryptContent(sample, passphrase);
    } catch {
      return false;
    }
  }
  useCrypt.setState({ passphrase, salt: sample?.salt || useCrypt.getState().salt, entries: {} });
  return true;
}

const inflight = new Set<string>();

// Decrypts a panel in the background when its ciphertext changes.
export function ensureDecrypted(p: Panel) {
  if (!isEncrypted(p)) return;
  const { passphrase, entries } = useCrypt.getState();
  if (!passphrase) return;
  const e = entries[p.id];
  if (e && (e.pending > 0 || e.ct === p.enc.ct)) return;
  const key = `${p.id}:${p.enc.ct}`;
  if (inflight.has(key)) return;
  inflight.add(key);
  decryptContent(p.enc, passphrase)
    .then((content) => {
      const cur = useCrypt.getState().entries[p.id];
      if (cur && cur.pending > 0) return;
      setEntry(p.id, { ct: p.enc.ct, content, pending: 0 });
    })
    .catch(() => setEntry(p.id, { ct: p.enc.ct, content: null, failed: true, pending: 0 }))
    .finally(() => inflight.delete(key));
}

// The decrypted view of a panel: the plain fields plus the decrypted
// content. null while it is locked or still decrypting.
export function decryptedView(p: Panel, entries = useCrypt.getState().entries): Panel | null {
  if (!isEncrypted(p)) return p;
  const e = entries[p.id];
  if (!e || !e.content || (e.pending === 0 && e.ct !== p.enc.ct)) return null;
  const out: Panel = { id: p.id, type: p.type };
  for (const [k, v] of Object.entries(p)) if (isPlainKey(k) && k !== 'enc') out[k] = v;
  return { ...out, ...e.content } as Panel;
}

const chains = new Map<string, Promise<unknown>>();

// Applies an edit to an encrypted panel: plain fields go as they are, content
// fields are merged into the decrypted content and the whole lot re-sealed.
// The new content shows at once; the ciphertext follows a moment later.
export function encryptedUpdate(p: Panel, fields: Partial<Panel>, send: (fields: Partial<Panel>) => void) {
  const { passphrase, salt, entries } = useCrypt.getState();
  const plain: Partial<Panel> = {};
  const changes: [string, unknown][] = [];
  for (const [k, v] of Object.entries(fields)) {
    if (isPlainKey(k)) plain[k] = v;
    else changes.push([k, v]);
  }
  if (Object.keys(plain).length) send(plain);
  const e = entries[p.id];
  if (!changes.length || !passphrase || !e?.content || !isEncrypted(p)) return;
  const content = { ...e.content };
  for (const [k, v] of changes) {
    if (v === null || v === undefined) delete content[k];
    else content[k] = v;
  }
  setEntry(p.id, { ...e, content, pending: e.pending + 1 });
  const useSalt = salt || p.enc.salt;
  const run = (chains.get(p.id) || Promise.resolve()).then(async () => {
    try {
      const enc = await encryptContent(content, passphrase, useSalt);
      const cur = useCrypt.getState().entries[p.id];
      if (cur) setEntry(p.id, { ...cur, ct: enc.ct, pending: Math.max(0, cur.pending - 1) });
      send({ enc });
    } catch {
      const cur = useCrypt.getState().entries[p.id];
      if (cur) setEntry(p.id, { ...cur, pending: Math.max(0, cur.pending - 1) });
    }
  });
  chains.set(p.id, run);
}

// Turns encryption on for a panel: returns the fields to send, which add
// enc and remove the readable content.
export async function encryptPanelFields(p: Panel): Promise<Partial<Panel>> {
  const { passphrase, salt } = useCrypt.getState();
  if (!passphrase) throw new Error('No passphrase');
  const content = contentOf(p);
  const enc = await encryptContent(content, passphrase, salt || undefined);
  if (!salt) useCrypt.setState({ salt: enc.salt });
  setEntry(p.id, { ct: enc.ct, content, pending: 0 });
  const fields: Partial<Panel> = { enc };
  for (const k of Object.keys(content)) fields[k] = null;
  return fields;
}

// Turns encryption off: the decrypted content goes back as readable fields.
export function decryptPanelFields(p: Panel): Partial<Panel> | null {
  const view = decryptedView(p);
  if (!view) return null;
  const fields: Partial<Panel> = { enc: null };
  for (const [k, v] of Object.entries(view)) if (!isPlainKey(k)) fields[k] = v;
  setEntry(p.id, null);
  return fields;
}
