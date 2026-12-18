import type { Access, BoardSettings, Op, OpResult, Panel } from './types';

// The PHP API lives at the site root; the app is served from /next/.
const API = import.meta.env.VITE_API_BASE ?? '/';
const TOKEN_KEY = 'authToken'; // shared with the old app, so one login covers both

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function getToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function setToken(token: string) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable */
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(init.headers as Record<string, string>) };
  const token = getToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
    headers['X-Auth-Token'] = token; // some hosts strip Authorization
  }
  const res = await fetch(API + path, { ...init, headers, cache: 'no-store' });
  const text = await res.text();
  let body: unknown = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = {};
  }
  if (!res.ok) {
    const msg = (body as { error?: string }).error || `Request failed (${res.status})`;
    throw new ApiError(res.status, msg);
  }
  return body as T;
}

// Sends an image to upload.php and returns its address on the site.
export async function uploadFile(file: Blob, name: string): Promise<string> {
  const form = new FormData();
  form.append('file', file, name);
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
    headers['X-Auth-Token'] = token;
  }
  const res = await fetch(API + 'upload.php', { method: 'POST', body: form, headers });
  const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!res.ok || !body.url) throw new ApiError(res.status, body.error || `Upload failed (${res.status})`);
  return body.url;
}

export type Me = { email: string; userId: string; lastBoardId: string | null };

export const api = {
  me: () => request<Me>('auth.php?action=me', { method: 'POST', body: '{}' }),
  login: (email: string, password: string) =>
    request<{ token: string; email: string; userId: string; lastBoardId: string | null }>('auth.php?action=login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  register: (email: string, password: string) =>
    request<{ token: string; email: string; userId: string; lastBoardId: string | null }>('auth.php?action=register', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  verifyPassword: (password: string) =>
    request<{ verified: boolean }>('auth.php?action=verify_password', { method: 'POST', body: JSON.stringify({ password }) }),
  listBackgrounds: () =>
    request<{ backgrounds: { file: string; label: string }[] }>('backgrounds.php').then((r) => r.backgrounds || []),
  shares: (boardId: string) =>
    request<{ shares: { userId: string; email: string; sharedAt: string }[] }>(`board.php?action=shares&boardId=${encodeURIComponent(boardId)}`).then((r) => r.shares || []),
  addShare: (boardId: string, email: string) =>
    request<unknown>('board.php?action=shares', { method: 'POST', body: JSON.stringify({ boardId, email }) }),
  removeShare: (boardId: string, userId: string) =>
    request<unknown>('board.php?action=shares', { method: 'DELETE', body: JSON.stringify({ boardId, userId }) }),
  archives: () =>
    request<{ archives: ArchiveItem[] }>('board.php?action=archive&list=1&include=content').then((r) => r.archives || []),
  deleteArchive: (archiveId: string) =>
    request<unknown>('board.php?action=archive', { method: 'POST', body: JSON.stringify({ delete: true, archiveId }) }),
  templates: () =>
    request<{ templates: TemplateItem[] }>('board.php?action=templates&include=data').then((r) => r.templates || []),
  saveTemplate: (name: string, template: Panel) =>
    request<{ templateId: string }>('board.php?action=templates', { method: 'POST', body: JSON.stringify({ name, template }) }),
  deleteTemplate: (id: string) => request<unknown>(`board.php?action=templates&id=${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listBoardsWithContent: () =>
    request<{ boards: (BoardListItem & { content?: string })[] }>('board.php?list=1&include=content').then((r) => r.boards || []),
  importBoard: (board: { boardTitle: string; settings: BoardSettings; items: Panel[] }) =>
    request<{ boardId: string }>('board.php', { method: 'POST', body: JSON.stringify(board) }),
  logout: () => request<unknown>('auth.php?action=logout', { method: 'POST', body: '{}' }),
  listBoards: () =>
    request<{ boards: BoardListItem[] }>('board.php?list=1').then((r) => r.boards || []),
  createBoard: (title: string) =>
    request<{ boardId: string }>('board.php', {
      method: 'POST',
      // New boards start in the current format.
      body: JSON.stringify({ boardTitle: title, settings: { format: 2 }, items: [] }),
    }),
  deleteBoard: (id: string) => request<unknown>(`board.php?id=${encodeURIComponent(id)}`, { method: 'DELETE' }),
  loadBoard: (id: string, since?: number) =>
    request<SyncResponse>(`sync.php?board=${encodeURIComponent(id)}${since !== undefined ? `&since=${since}` : ''}`),
  upgradeBoard: (id: string, baseRev: number, items: Panel[]) =>
    request<{ rev: number; snapshotId: string }>(`sync.php?board=${encodeURIComponent(id)}&action=upgrade`, {
      method: 'POST',
      body: JSON.stringify({ baseRev, items }),
    }),
  snapshots: (id: string) =>
    request<{ snapshots: { id: string; reason: string; rev: number; createdAt: string }[] }>(`sync.php?board=${encodeURIComponent(id)}&action=snapshots`).then((r) => r.snapshots || []),
  restoreSnapshot: (id: string, snapshotId: string) =>
    request<{ rev: number; snapshotId: string }>(`sync.php?board=${encodeURIComponent(id)}&action=restore`, {
      method: 'POST',
      body: JSON.stringify({ snapshotId }),
    }),
  sendOps: (id: string, clientId: string, ops: Op[]) =>
    request<PostResponse>(`sync.php?board=${encodeURIComponent(id)}`, {
      method: 'POST',
      body: JSON.stringify({ clientId, ops }),
    }),
};

export type BoardListItem = {
  id: string;
  title: string;
  updated_at: string;
  is_public: number | string;
  is_default: number | string;
  is_owner: number | string;
  is_shared: number | string;
};

export type SyncResponse = {
  full: boolean;
  boardId: string;
  rev: number;
  title: string;
  settings: BoardSettings;
  access: Access;
  items?: Panel[];
  panels?: Panel[];
  deleted?: string[];
};

export type PostResponse = { rev: number; results: OpResult[]; panels: Panel[]; deleted: string[] };

export type ArchiveItem = {
  id: string;
  panel_title: string | null;
  panel_type: string | null;
  board_id: string | null;
  board_title: string | null;
  archived_at: string;
  content?: string;
};

export type TemplateItem = { id: string; name: string; type: string; updated_at: string; template: Panel };
