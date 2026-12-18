import { create } from 'zustand';
import { api, getToken, setToken, type BoardListItem, type Me } from './api';
import { SyncEngine, type EngineState } from './sync/engine';
import { clearAllOutboxes } from './sync/outbox';
import { lockAll } from './crypto';
import type { OpInput } from './types';

function tabClientId(): string {
  try {
    let id = sessionStorage.getItem('draggle.clientId');
    if (!id) {
      id = `c${Math.random().toString(36).slice(2, 10)}`;
      sessionStorage.setItem('draggle.clientId', id);
    }
    return id;
  } catch {
    return `c${Math.random().toString(36).slice(2, 10)}`;
  }
}

type AppState = {
  me: Me | null;
  authChecked: boolean;
  boards: BoardListItem[];
  board: EngineState;
  setBoard: (s: EngineState) => void;
};

const emptyBoard: EngineState = {
  boardId: null,
  rev: 0,
  local: null,
  access: { edit: false, owner: false },
  status: 'loading',
  pending: 0,
  error: '',
  notices: [],
};

export const useApp = create<AppState>((set) => ({
  me: null,
  authChecked: false,
  boards: [],
  board: emptyBoard,
  setBoard: (board) => set({ board }),
}));

export const engine = new SyncEngine({
  api,
  kv: localStorage,
  clientId: tabClientId(),
  onChange: (s) => useApp.getState().setBoard(s),
});

export function dispatch(op: OpInput) {
  return engine.dispatch(op);
}

const LAST_BOARD = 'draggle.next.lastBoard';

export async function checkAuth() {
  if (!getToken()) {
    useApp.setState({ me: null, authChecked: true });
    return;
  }
  try {
    const me = await api.me();
    useApp.setState({ me, authChecked: true });
  } catch {
    useApp.setState({ me: null, authChecked: true });
  }
}

export async function login(email: string, password: string, register = false) {
  const res = register ? await api.register(email, password) : await api.login(email, password);
  setToken(res.token);
  useApp.setState({ me: { email: res.email, userId: res.userId, lastBoardId: res.lastBoardId } });
}

export async function logout() {
  try {
    await engine.flush();
    await api.logout();
  } catch {
    /* signing out locally anyway */
  }
  engine.close();
  lockAll();
  clearAllOutboxes(localStorage);
  setToken('');
  useApp.setState({ me: null, boards: [], board: emptyBoard });
}

export async function refreshBoards() {
  const boards = await api.listBoards();
  useApp.setState({ boards });
  return boards;
}

export async function openBoard(id: string) {
  const me = useApp.getState().me;
  if (!me) return;
  try {
    localStorage.setItem(LAST_BOARD, id);
  } catch {
    /* ignore */
  }
  const url = new URL(window.location.href);
  url.searchParams.set('board', id);
  window.history.replaceState(null, '', url);
  await engine.open(id, me.userId);
}

export function initialBoardId(boards: BoardListItem[]): string | null {
  const fromUrl = new URL(window.location.href).searchParams.get('board');
  if (fromUrl) return fromUrl;
  const me = useApp.getState().me;
  let last: string | null = null;
  try {
    last = localStorage.getItem(LAST_BOARD);
  } catch {
    /* ignore */
  }
  const ids = new Set(boards.map((b) => b.id));
  if (last && ids.has(last)) return last;
  if (me?.lastBoardId && ids.has(me.lastBoardId)) return me.lastBoardId;
  const def = boards.find((b) => Number(b.is_default) === 1);
  return def?.id || boards[0]?.id || null;
}

// Catch-up: when the tab regains focus, comes back online, and every 30
// seconds while visible.
export function startCatchUpLoop() {
  const tick = () => {
    if (document.visibilityState === 'visible') void engine.catchUp();
  };
  window.addEventListener('focus', tick);
  window.addEventListener('online', () => {
    void engine.flush();
    tick();
  });
  document.addEventListener('visibilitychange', tick);
  // Commit whatever is being typed before the page goes away; the queue is
  // in localStorage, so it is sent on the next visit if not now.
  const commitTyping = () => (document.activeElement as HTMLElement | null)?.blur?.();
  window.addEventListener('pagehide', commitTyping);
  window.addEventListener('beforeunload', commitTyping);
  setInterval(tick, 30000);
}
