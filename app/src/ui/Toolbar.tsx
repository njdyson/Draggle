import { lockAll, useCrypt } from '../crypto';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { dispatch, logout, openBoard, refreshBoards, useApp, engine } from '../store';
import { useView } from '../view';
import { fitToWindow, addPanelAt } from './Canvas';
import { panelTypesFor } from '../panels/bodies';
import type { BoardData, BoardSettings } from '../types';
import type { SyncStatus } from '../sync/engine';
import { ArchiveDialog, SearchDialog, ShareDialog, TemplatesDialog, exportBoard, useImportBoard } from './Dialogs';
import { toast } from './Notices';
import { Icon } from './Icon';
import { openAiSettings } from './AiDialogs';
import { useAi } from '../ai';

const STATUS: Record<SyncStatus, string> = {
  loading: 'Loading…',
  saved: 'Saved',
  saving: 'Saving…',
  offline: 'Offline, will retry',
  error: 'Not saved, retrying',
  readonly: 'View only',
  signedout: 'Signed out',
};

export function SyncBadge() {
  const { status, pending, error } = useApp((s) => s.board);
  return (
    <button
      className={`sync sync-${status}`}
      data-testid="sync-status"
      title={error || (pending ? `${pending} change(s) waiting` : 'All changes saved')}
      onClick={() => void engine.flush()}
    >
      <span className="dot" /> {STATUS[status]}
      {pending > 0 && status !== 'saving' ? ` (${pending})` : ''}
    </button>
  );
}

export function Toolbar({ board, mobile }: { board: BoardData; mobile: boolean }) {
  const me = useApp((s) => s.me);
  const boards = useApp((s) => s.boards);
  const boardId = useApp((s) => s.board.boardId);
  const access = useApp((s) => s.board.access);
  const zoom = useView((s) => s.zoom);
  const cryptOpen = useCrypt((s) => !!s.passphrase);
  const [open, setOpen] = useState<'boards' | 'add' | 'user' | 'settings' | 'search' | 'archive' | 'share' | 'templates' | null>(null);
  const importBoard = useImportBoard();
  const aiOn = useAi((s) => !!s.status?.configured);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen('search');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Close a toolbar menu when tapping or clicking anywhere outside it
  // (mouse users also get onMouseLeave). On touch screens the tap that
  // closes the menu is swallowed, so it doesn't also open whatever was
  // underneath.
  useEffect(() => {
    if (open !== 'boards' && open !== 'add' && open !== 'user') return;
    const swallow = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t?.closest?.('.tb-menu, [data-menu-toggle]')) return;
      setOpen(null);
      if (e.pointerType !== 'mouse') {
        window.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 600);
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open]);

  // On phones the toolbar menus are sheets that slide up from the bottom.
  const menuClass = mobile ? 'menu tb-menu m-menu-sheet' : 'menu tb-menu';

  const setZoomCentered = (z: number) => {
    const v = useView.getState();
    const vw = window.innerWidth;
    const vh = window.innerHeight - 48;
    const cx = v.panX + vw / 2 / v.zoom;
    const cy = v.panY + vh / 2 / v.zoom;
    const nz = Math.min(2, Math.max(0.2, z));
    v.setView({ zoom: nz, panX: cx - vw / 2 / nz, panY: cy - vh / 2 / nz });
  };

  return (
    <header className={`toolbar ${mobile ? 'm-toolbar' : ''}`}>
      <div className="tb-left">
        <button className="tb-board" data-menu-toggle onClick={() => setOpen(open === 'boards' ? null : 'boards')} data-testid="board-picker">
          {mobile ? (
            <>
              <span className="m-title-text">{board.title || 'Untitled board'}</span>
              <Icon name="down" />
            </>
          ) : (
            <>
              {board.title || 'Untitled board'} <span className="tb-caret">▾</span>
            </>
          )}
        </button>
        {open === 'boards' && (
          <div className={menuClass} onMouseLeave={() => setOpen(null)}>
            {boards.map((b) => (
              <button key={b.id} className={b.id === boardId ? 'current' : ''} onClick={() => (setOpen(null), void openBoard(b.id))}>
                {b.title || 'Untitled'} {Number(b.is_shared) === 1 && Number(b.is_owner) !== 1 ? '(shared)' : ''}
              </button>
            ))}
            <hr />
            <button
              onClick={async () => {
                setOpen(null);
                const title = window.prompt('Name for the new board', 'New board');
                if (!title) return;
                const res = await api.createBoard(title.trim());
                await refreshBoards();
                await openBoard(res.boardId);
              }}
            >
              + New board
            </button>
          </div>
        )}
        {access.edit && !mobile && (
          <span className="tb-add">
            <button data-menu-toggle onClick={() => setOpen(open === 'add' ? null : 'add')} title="New panel">
              + Panel
            </button>
            {open === 'add' && (
              <div className={menuClass} onMouseLeave={() => setOpen(null)}>
                {panelTypesFor(board).map((t) => (
                  <button
                    key={t.type}
                    onClick={() => {
                      const v = useView.getState();
                      addPanelAt(t.type, board, v.panX + 60 / v.zoom, v.panY + 60 / v.zoom);
                      setOpen(null);
                    }}
                  >
                    {t.label}
                  </button>
                ))}
                <hr />
                <button onClick={() => setOpen('templates')}>From a template…</button>
              </div>
            )}
          </span>
        )}
      </div>
      <div className="tb-right">
        {!mobile && (
          <button className="tb-icon" onClick={() => setOpen('search')} title="Search (Ctrl+K)" aria-label="Search" data-testid="open-search">
            <Icon name="search" />
          </button>
        )}
        {!mobile && (
          <span className="zoom">
            <button onClick={() => setZoomCentered(zoom / 1.2)} aria-label="Zoom out">
              −
            </button>
            <button onClick={() => setZoomCentered(1)} title="Actual size" data-testid="zoom-level">
              {Math.round(zoom * 100)}%
            </button>
            <button onClick={() => setZoomCentered(zoom * 1.2)} aria-label="Zoom in">
              +
            </button>
            <button onClick={() => fitToWindow(board, window.innerWidth, window.innerHeight - 48)} title="Fit the whole board in the window">
              Fit
            </button>
          </span>
        )}
        <SyncBadge />
        <button className="tb-user" data-menu-toggle onClick={() => setOpen(open === 'user' ? null : 'user')} aria-label="Menu" data-testid="main-menu">
          {mobile ? <Icon name="more" className="m-more-icon" /> : '☰'}
        </button>
        {open === 'user' && (
          <div className={`${menuClass} right`} onMouseLeave={() => setOpen(null)}>
            <div className="menu-label">This board</div>
            {access.edit && (
              <button
                onClick={() => {
                  setOpen(null);
                  const title = window.prompt('Rename board', board.title);
                  if (title !== null && title.trim()) {
                    dispatch({ type: 'update_board', title: title.trim() });
                    setTimeout(() => void refreshBoards(), 1500);
                  }
                }}
              >
                Rename board
              </button>
            )}
            <button onClick={() => setOpen('settings')}>Board settings</button>
            {access.edit && board.order.some((id) => board.panels[id].type === 'area') && (
              <button data-testid="edit-areas" onClick={() => (setOpen(null), useView.getState().setEditAreas(!useView.getState().editAreas))}>
                {useView.getState().editAreas ? 'Lock areas' : 'Edit areas'}
              </button>
            )}
            {access.owner && <button onClick={() => setOpen('share')}>Share…</button>}
            <button onClick={() => setOpen('archive')} data-testid="open-archive">
              Archive
            </button>
            <hr />
            <button onClick={() => (setOpen(null), exportBoard(board))}>Export board</button>
            <button onClick={() => (setOpen(null), importBoard())}>Import board…</button>
            {access.owner && (
              <button
                className="danger"
                onClick={async () => {
                  setOpen(null);
                  if (!window.confirm(`Delete the board "${board.title || 'Untitled'}" and everything on it? This cannot be undone.`)) return;
                  try {
                    await api.deleteBoard(boardId!);
                    await refreshBoards();
                    const next = useApp.getState().boards[0];
                    if (next) await openBoard(next.id);
                    toast('Board deleted.');
                  } catch (e) {
                    toast(`Could not delete the board: ${e instanceof Error ? e.message : ''}`);
                  }
                }}
              >
                Delete board
              </button>
            )}
            <hr />
            <div className="menu-label menu-email">{me?.email}</div>
            {aiOn && (
              <button onClick={() => (setOpen(null), openAiSettings())} data-testid="open-ai-settings">
                AI settings…
              </button>
            )}
            {cryptOpen && (
              <button
                onClick={() => {
                  setOpen(null);
                  lockAll();
                  toast('Encrypted panels locked.');
                }}
              >
                Lock encrypted panels
              </button>
            )}
            <button onClick={() => void logout()}>Sign out</button>
          </div>
        )}
      </div>
      {mobile && (open === 'boards' || open === 'user') && <div className="m-sheet-backdrop" />}
      {open === 'search' && <SearchDialog board={board} close={() => setOpen(null)} />}
      {open === 'archive' && <ArchiveDialog board={board} close={() => setOpen(null)} />}
      {open === 'share' && boardId && <ShareDialog boardId={boardId} close={() => setOpen(null)} />}
      {open === 'templates' && <TemplatesDialog board={board} close={() => setOpen(null)} />}
      {open === 'settings' && <SettingsDialog board={board} canEdit={access.edit} isOwner={access.owner} close={() => setOpen(null)} />}
    </header>
  );
}

function SettingsDialog({ board, canEdit, isOwner, close }: { board: BoardData; canEdit: boolean; isOwner: boolean; close: () => void }) {
  const [bgs, setBgs] = useState<{ file: string; label: string }[]>([]);
  const s = board.settings;
  useEffect(() => {
    api.listBackgrounds().then(setBgs).catch(() => setBgs([]));
  }, []);
  const set = (settings: Partial<BoardSettings>) => canEdit && dispatch({ type: 'update_board', settings });
  const aiOn = useAi((st) => !!st.status?.configured);
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog" role="dialog" aria-label="Board settings">
        <h2>Board settings</h2>
        <label>
          Background
          <select value={s.backgroundMode === 'color' ? '__color' : s.background || ''} disabled={!canEdit} onChange={(e) => (e.target.value === '__color' ? set({ backgroundMode: 'color' }) : set({ backgroundMode: 'image', background: e.target.value }))}>
            <option value="__color">Plain colour</option>
            {bgs.map((b) => (
              <option key={b.file} value={b.file}>
                {b.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Colour
          <input type="color" value={s.backgroundColor || '#303030'} disabled={!canEdit} onChange={(e) => set({ backgroundColor: e.target.value })} />
        </label>
        <label>
          Panel opacity
          <input type="range" min={0.3} max={1} step={0.05} value={Number(s.opacity ?? 0.9)} disabled={!canEdit} onChange={(e) => set({ opacity: Number(e.target.value) })} />
        </label>
        <label>
          Font size
          <input type="number" min={10} max={28} value={Number(s.fontSize ?? 15)} disabled={!canEdit} onChange={(e) => set({ fontSize: Number(e.target.value) })} />
        </label>
        <label>
          Theme
          <select value={s.theme === 'light' ? 'light' : 'dark'} disabled={!canEdit} onChange={(e) => set({ theme: e.target.value as 'light' | 'dark' })}>
            <option value="dark">Dark</option>
            <option value="light">Light</option>
          </select>
        </label>
        {aiOn && (
          <div className="brief">
            <div>Board brief for AI</div>
            <textarea
              rows={5}
              defaultValue={s.aiBrief || ''}
              disabled={!canEdit}
              maxLength={20000}
              placeholder="Background the AI should always know on this board: canon, tone, goals, style rules…"
              onBlur={(e) => e.currentTarget.value !== (s.aiBrief || '') && set({ aiBrief: e.currentTarget.value })}
              data-testid="ai-brief"
            />
            <div className="muted small">Sent with every Write with AI request on this board{s.isPublic ? '. This board is public, so anyone with the link can read the brief.' : '.'}</div>
          </div>
        )}
        {isOwner && (
          <>
            <label className="check">
              <input type="checkbox" checked={!!s.isPublic} onChange={(e) => set({ isPublic: e.target.checked })} /> Anyone with the link can view
            </label>
            <label className="check">
              <input type="checkbox" checked={!!s.isDefault} onChange={(e) => set({ isDefault: e.target.checked })} /> Open this board by default
            </label>
          </>
        )}
        <div className="dialog-actions">
          <button onClick={close}>Done</button>
        </div>
      </div>
    </div>
  );
}
