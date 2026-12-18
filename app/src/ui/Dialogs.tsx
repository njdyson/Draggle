import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, type ArchiveItem, type BoardListItem, type TemplateItem } from '../api';
import type { BoardData, Panel } from '../types';
import { getLayout, maxZ, stripMeta, withFreshIds } from '../board';
import { dispatch, openBoard, refreshBoards, useApp } from '../store';
import { useView } from '../view';
import { forBoard, FORMAT, upgradePanel } from '../format2';
import { panelText } from './PanelFrame';
import { toast } from './Notices';

function Dialog({ title, close, children, wide }: { title: string; close: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className={`dialog ${wide ? 'wide' : ''}`} role="dialog" aria-label={title}>
        <h2>{title}</h2>
        {children}
        <div className="dialog-actions">
          <button onClick={close}>Close</button>
        </div>
      </div>
    </div>
  );
}

export function centerOn(p: Panel) {
  const l = getLayout(p);
  const v = useView.getState();
  const vw = window.innerWidth;
  const vh = window.innerHeight - 48;
  v.setView({ panX: l.left + l.width / 2 - vw / 2 / v.zoom, panY: l.top + Math.min(l.height, vh / v.zoom) / 2 - vh / 2 / v.zoom });
  requestAnimationFrame(() => {
    const el = document.querySelector(`[data-panel-id="${CSS.escape(p.id)}"]`);
    el?.classList.add('flash');
    setTimeout(() => el?.classList.remove('flash'), 1200);
  });
}

// Ctrl/Cmd+K: search this board's panels and every board's content.
export function SearchDialog({ board, close }: { board: BoardData; close: () => void }) {
  const [q, setQ] = useState('');
  const [boards, setBoards] = useState<(BoardListItem & { content?: string })[]>([]);
  const currentId = useApp((s) => s.board.boardId);
  useEffect(() => {
    api.listBoardsWithContent().then(setBoards).catch(() => setBoards([]));
  }, []);
  const needle = q.trim().toLowerCase();
  const panels = useMemo(
    () => (needle ? board.order.map((id) => board.panels[id]).filter((p) => panelText(p).toLowerCase().includes(needle)) : []),
    [needle, board],
  );
  const otherBoards = needle
    ? boards.filter((b) => b.id !== currentId && `${b.title} ${b.content || ''}`.toLowerCase().includes(needle))
    : [];
  return (
    <Dialog title="Search" close={close} wide>
      <input autoFocus placeholder="Search panels and boards" value={q} onChange={(e) => setQ(e.target.value)} data-testid="search-input" />
      {needle && (
        <div className="results">
          <div className="menu-label">On this board</div>
          {panels.length === 0 && <div className="empty">No panels match.</div>}
          {panels.map((p) => (
            <button
              key={p.id}
              className="result"
              onClick={() => {
                centerOn(p);
                close();
              }}
            >
              <b>{p.title || 'Untitled'}</b> <span className="muted">{snippet(panelText(p), needle)}</span>
            </button>
          ))}
          <div className="menu-label">Other boards</div>
          {otherBoards.length === 0 && <div className="empty">No other boards match.</div>}
          {otherBoards.map((b) => (
            <button
              key={b.id}
              className="result"
              onClick={() => {
                close();
                void openBoard(b.id);
              }}
            >
              <b>{b.title || 'Untitled'}</b> <span className="muted">{snippet(b.content || '', needle)}</span>
            </button>
          ))}
        </div>
      )}
    </Dialog>
  );
}

function snippet(text: string, needle: string) {
  const flat = text.replace(/\s+/g, ' ');
  const i = flat.toLowerCase().indexOf(needle);
  if (i < 0) return '';
  const start = Math.max(0, i - 30);
  return `${start > 0 ? '…' : ''}${flat.slice(start, i + needle.length + 50)}…`;
}

export function ArchiveDialog({ board, close }: { board: BoardData; close: () => void }) {
  const [items, setItems] = useState<ArchiveItem[] | null>(null);
  const [q, setQ] = useState('');
  const load = () => api.archives().then(setItems).catch(() => setItems([]));
  useEffect(() => {
    void load();
  }, []);
  const needle = q.trim().toLowerCase();
  const shown = (items || []).filter((a) => !needle || `${a.panel_title} ${a.board_title} ${a.content || ''}`.toLowerCase().includes(needle));
  return (
    <Dialog title="Archive" close={close} wide>
      <input placeholder="Search the archive" value={q} onChange={(e) => setQ(e.target.value)} />
      {items === null && <div className="empty">Loading…</div>}
      {items && shown.length === 0 && <div className="empty">Nothing archived{needle ? ' matches' : ' yet'}.</div>}
      <div className="results">
        {shown.map((a) => (
          <div key={a.id} className="result-row">
            <div>
              <b>{a.panel_title || 'Untitled'}</b>{' '}
              <span className="muted">
                {a.panel_type} · from {a.board_title || 'a board'} · {a.archived_at}
              </span>
            </div>
            <span>
              <button
                onClick={() => {
                  const v = useView.getState();
                  dispatch({ type: 'restore_archive', archiveId: a.id, layout: { left: v.panX + 60 / v.zoom, top: v.panY + 60 / v.zoom, zIndex: maxZ(board) + 1 } });
                  setItems((items || []).filter((x) => x.id !== a.id));
                  toast(`Restoring "${a.panel_title || 'panel'}" to this board.`);
                }}
              >
                Restore here
              </button>
              <button
                className="danger"
                onClick={async () => {
                  if (!window.confirm(`Delete "${a.panel_title || 'this panel'}" for good? This cannot be undone.`)) return;
                  await api.deleteArchive(a.id);
                  void load();
                }}
              >
                Delete
              </button>
            </span>
          </div>
        ))}
      </div>
    </Dialog>
  );
}

export function ShareDialog({ boardId, close }: { boardId: string; close: () => void }) {
  const [shares, setShares] = useState<{ userId: string; email: string }[] | null>(null);
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const load = () => api.shares(boardId).then(setShares).catch((e) => setError(e.message));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardId]);
  return (
    <Dialog title="Share board" close={close}>
      <p className="muted">People you add can view and edit this board. They need a Draggle account.</p>
      <form
        className="row"
        onSubmit={async (e) => {
          e.preventDefault();
          setError('');
          try {
            await api.addShare(boardId, email.trim());
            setEmail('');
            void load();
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not share');
          }
        }}
      >
        <input type="email" placeholder="Their email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <button type="submit">Add</button>
      </form>
      {error && <div className="error">{error}</div>}
      <div className="results">
        {shares?.length === 0 && <div className="empty">Not shared with anyone yet.</div>}
        {shares?.map((s) => (
          <div key={s.userId} className="result-row">
            <span>{s.email}</span>
            <button
              className="danger"
              onClick={async () => {
                await api.removeShare(boardId, s.userId);
                void load();
              }}
            >
              Remove
            </button>
          </div>
        ))}
      </div>
    </Dialog>
  );
}

export function TemplatesDialog({ board, close }: { board: BoardData; close: () => void }) {
  const [items, setItems] = useState<TemplateItem[] | null>(null);
  const load = () => api.templates().then(setItems).catch(() => setItems([]));
  useEffect(() => {
    void load();
  }, []);
  return (
    <Dialog title="Add from a template" close={close}>
      {items === null && <div className="empty">Loading…</div>}
      {items?.length === 0 && <div className="empty">No templates yet. Use “Save as template” in a panel’s menu.</div>}
      <div className="results">
        {items?.map((t) => (
          <div key={t.id} className="result-row">
            <button
              className="result"
              onClick={() => {
                const v = useView.getState();
                const l = getLayout(t.template);
                const panel = forBoard(withFreshIds(t.template), board);
                dispatch({
                  type: 'create_panel',
                  panel: { ...panel, layoutDesktop: { left: v.panX + 60 / v.zoom, top: v.panY + 60 / v.zoom, width: l.width, height: l.height, zIndex: maxZ(board) + 1 } },
                });
                close();
              }}
            >
              <b>{t.name}</b> <span className="muted">{t.type}</span>
            </button>
            <button
              className="danger"
              onClick={async () => {
                if (!window.confirm(`Delete the template "${t.name}"?`)) return;
                await api.deleteTemplate(t.id);
                void load();
              }}
            >
              Delete
            </button>
          </div>
        ))}
      </div>
    </Dialog>
  );
}

export async function saveAsTemplate(p: Panel) {
  const name = window.prompt('Template name', p.title || 'Template');
  if (!name) return;
  try {
    await api.saveTemplate(name.trim(), stripMeta(p));
    toast(`Saved "${name.trim()}" as a template.`);
  } catch (e) {
    toast(`Could not save the template: ${e instanceof Error ? e.message : ''}`);
  }
}

export function exportBoard(board: BoardData) {
  const data = {
    boardTitle: board.title,
    settings: { ...board.settings, isDefault: false },
    items: board.order.map((id) => stripMeta(board.panels[id])),
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(board.title || 'board').replace(/[\\/:*?"<>|]+/g, '_')}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function useImportBoard() {
  const input = useRef<HTMLInputElement | null>(null);
  const pick = () => {
    if (!input.current) {
      const el = document.createElement('input');
      el.type = 'file';
      el.accept = 'application/json,.json';
      el.onchange = async () => {
        const file = el.files?.[0];
        el.value = '';
        if (!file) return;
        try {
          const data = JSON.parse(await file.text());
          const items: Panel[] = Array.isArray(data.items) ? data.items.filter((p: Panel) => p && typeof p.type === 'string').map(withFreshIds) : [];
          const res = await api.importBoard({
            boardTitle: String(data.boardTitle || file.name.replace(/\.json$/i, '') || 'Imported board'),
            settings: { ...(data.settings || {}), isDefault: false, isPublic: false, format: FORMAT },
            items: items.map((p, i) => upgradePanel({ ...p, layoutDesktop: getLayout((data.items as Panel[]).filter((x) => x && typeof x.type === 'string')[i]) })),
          });
          await refreshBoards();
          await openBoard(res.boardId);
          toast('Board imported.');
        } catch (e) {
          toast(`Could not import that file: ${e instanceof Error ? e.message : ''}`);
        }
      };
      input.current = el;
    }
    input.current.click();
  };
  return pick;
}
