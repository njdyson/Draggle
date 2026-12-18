import { useMemo, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import type { BoardData, Panel, Todo } from '../types';
import { getLayout, shelfEntryId, stripMeta } from '../board';
import { dispatch, useApp } from '../store';
import { toast } from './Notices';
import { LockedOverlay, unlocked } from './PanelFrame';
import { bodyFor, PANEL_TYPES, PANEL_TYPES_V2, panelTypesFor, listStyleOf } from '../panels/bodies';
import { docText, isoDate } from '../format2';
import { SyncBadge } from './Toolbar';
import { takeOffShelf } from './Shelf';
import { toPlain } from '../html';
import { addPanelAt } from './Canvas';
import { isEncrypted } from '../crypto';
import { EncryptedOverlay, usePanelView } from './Encrypted';
import { Icon, type IconName } from './Icon';
import { openAiGenerate } from './AiDialogs';
import { aiTargetOf, useAi } from '../ai';

export { Icon };

// Phones and narrow windows: the board as a list of cards (in reading
// order), each opening full screen. Same data and editors as the canvas.

// Which panel is open full screen. The app hides the board toolbar while
// one is open, so it lives outside this component.
export const useMobile = create<{ openId: string | null; setOpenId: (id: string | null) => void }>((set) => ({
  openId: null,
  setOpenId: (openId) => set({ openId }),
}));

export function MobileList({ board, edit }: { board: BoardData; edit: boolean }) {
  const { openId, setOpenId } = useMobile();
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const ids = useMemo(
    () =>
      board.order.filter((id) => board.panels[id].type !== 'area').sort((a, b) => {
        const la = getLayout(board.panels[a]);
        const lb = getLayout(board.panels[b]);
        return la.top - lb.top || la.left - lb.left;
      }),
    [board],
  );
  const open = openId ? board.panels[openId] : null;
  if (open) return <MobilePanel panel={open} board={board} edit={edit} onBack={() => setOpenId(null)} />;

  const q = query.trim().toLowerCase();
  const shown = q ? ids.filter((id) => searchText(board.panels[id]).includes(q)) : ids;
  const add = (type: string) => {
    const last = ids.length ? getLayout(board.panels[ids[ids.length - 1]]) : { top: 0, height: 0 };
    setOpenId(addPanelAt(type, board, 20, last.top + last.height + 20));
    setAdding(false);
  };

  return (
    <div className="m-home">
      <div className="mobile-list" data-testid="mobile-list">
        {ids.length > 3 && (
          <label className="m-search">
            <Icon name="search" />
            <input type="search" placeholder="Search panels" aria-label="Search panels" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
        )}
        <div className="m-cards">
          {shown.map((id) => (
            <Card key={id} panel={board.panels[id]} onOpen={() => setOpenId(id)} />
          ))}
        </div>
        {ids.length === 0 && <div className="m-empty">This board has no panels yet.</div>}
        {ids.length > 0 && shown.length === 0 && <div className="m-empty">No panels match “{query}”.</div>}
      </div>
      {edit && (
        <button className="m-fab" onClick={() => setAdding(true)}>
          <Icon name="plus" /> New panel
        </button>
      )}
      {adding && (
        <Sheet title="New panel" onClose={() => setAdding(false)}>
          <div className="m-type-grid">
            {panelTypesFor(board)
              .filter((t) => t.type !== 'area')
              .map((t) => (
                <button key={t.type} onClick={() => add(t.type)}>
                  <span className={`m-icon m-icon-${iconFor(t.type)}`}>
                    <Icon name={iconFor(t.type)} />
                  </span>
                  {t.label}
                </button>
              ))}
          </div>
        </Sheet>
      )}
    </div>
  );
}

// A sheet that slides up from the bottom, over a dimmed page.
export function Sheet({ title, onClose, children }: { title?: string; onClose: () => void; children: ReactNode }) {
  return (
    <>
      <div className="m-sheet-backdrop" onClick={onClose} />
      <div className="m-sheet" role="dialog" aria-label={title}>
        <div className="m-sheet-handle" />
        {title && <h2>{title}</h2>}
        {children}
      </div>
    </>
  );
}

function Card({ panel: p, onOpen }: { panel: Panel; onOpen: () => void }) {
  const icon = iconFor(p.type, p);
  const locked = isEncrypted(p);
  const todos = !locked && Array.isArray(p.todos) ? p.todos : null;
  const checks = todos && listStyleOf(p) === 'checklist';
  const openTodos = todos ? todos.filter((t) => !(checks && t.checked)) : [];
  const preview = todos ? openTodos.slice(0, 3) : [];
  const note = !locked && p.type === 'note' ? (p.doc ? docText(p.doc) : toPlain(p.content)).trim() : '';
  const wide = preview.length > 0 || note.length > 0;
  const done = checks && todos.length > 0 && openTodos.length === 0;
  const tint = p.panelBg ? { backgroundColor: p.panelBg } : undefined;
  return (
    <button className={`mobile-item m-card ${wide ? 'wide' : ''}`} onClick={onOpen}>
      <span className="m-card-head">
        <span className={`m-icon m-icon-${icon}`} style={tint}>
          <Icon name={icon} />
        </span>
        <span className="m-card-titles">
          <span className="mobile-title">{p.title || 'Untitled'}</span>
          <span className={`mobile-meta ${done ? 'done' : ''}`}>{meta(p)}</span>
        </span>
        {wide && <Icon name="chevron" className="m-chevron" />}
      </span>
      {checks && todos.length > 0 && (
        <span className="m-progress" aria-hidden="true">
          <span style={{ width: `${(100 * (todos.length - openTodos.length)) / todos.length}%` }} />
        </span>
      )}
      {preview.length > 0 && (
        <span className="m-preview">
          {preview.map((t) => (
            <span key={t.id} className="m-preview-row">
              {checks ? <span className="m-ring" /> : <span className="m-bullet" />}
              <span className="m-preview-text">{toPlain(t.text || '') || ' '}</span>
              <DatePill todo={t} />
            </span>
          ))}
          {openTodos.length > preview.length && <span className="m-more">+{openTodos.length - preview.length} more</span>}
        </span>
      )}
      {note && <span className="m-note">{note.slice(0, 160)}</span>}
    </button>
  );
}

function DatePill({ todo }: { todo: Todo }) {
  const iso = isoDate(todo.date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const d = new Date(`${iso}T00:00:00`);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((d.getTime() - today.getTime()) / 86400000);
  const label = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return <span className={`m-date ${days < 0 ? 'overdue' : days === 0 ? 'today' : ''}`}>{label}</span>;
}

function typeLabel(type: string) {
  return [...PANEL_TYPES, ...PANEL_TYPES_V2].find((t) => t.type === type)?.label || type;
}

function meta(p: Panel): string {
  const type = typeLabel(p.type);
  if (isEncrypted(p)) return `${type} · encrypted`;
  if (p.todos) {
    const open = p.todos.filter((t) => !t.checked).length;
    if (listStyleOf(p) !== 'checklist') return `${type} · ${p.todos.length} item${p.todos.length === 1 ? '' : 's'}`;
    if (p.todos.length && !open) return 'All done';
    return `${open} of ${p.todos.length} open`;
  }
  if (p.type === 'note') return (p.doc ? docText(p.doc) : toPlain(p.content)).trim() ? 'Note' : 'Empty note';
  if (p.type === 'shelf') return `Shelf · ${(p.items || []).length} items`;
  return type;
}

function searchText(p: Panel): string {
  const parts = [p.title || '', meta(p)];
  if (isEncrypted(p)) return parts.join(' ').toLowerCase();
  if (p.todos) parts.push(...p.todos.map((t) => toPlain(t.text || '')));
  if (p.type === 'note') parts.push(p.doc ? docText(p.doc) : toPlain(p.content));
  if (p.type === 'shelf') parts.push(...(p.items || []).map((e) => e.title || e.panel?.title || ''));
  if (Array.isArray(p.videos)) parts.push(...p.videos.map((v) => v.title || ''));
  return parts.join(' ').toLowerCase();
}

function iconFor(type: string, p?: Panel): IconName {
  if (type === 'checklist' || type === 'process' || type === 'list') return 'list';
  if (['note', 'shelf', 'table', 'links', 'image', 'video', 'qna', 'area', 'widget'].includes(type)) return type as IconName;
  return p?.todos ? 'list' : 'note';
}

function MobilePanel({ panel, board, edit, onBack }: { panel: Panel; board: BoardData; edit: boolean; onBack: () => void }) {
  const pv = usePanelView(panel);
  const view = pv.view;
  const update = pv.update;
  const Body = view ? bodyFor(view) : undefined;
  const todos = view && Array.isArray(view.todos) ? view.todos : null;
  const checks = view && todos && todos.length > 0 && listStyleOf(view) === 'checklist';
  const doneCount = todos ? todos.filter((t) => t.checked).length : 0;
  const aiOn = useAi((s) => !!s.status?.configured);
  const [pickShelf, setPickShelf] = useState(false);
  const [, force] = useState(0);
  const shelves = board.order.filter((id) => board.panels[id].type === 'shelf' && id !== panel.id);
  const canShelve = edit && panel.type !== 'shelf' && panel.type !== 'area' && shelves.length > 0;
  return (
    <div className="mobile-panel" data-type={panel.type}>
      <div className="mobile-panel-head">
        <button className="m-back" onClick={onBack} aria-label="Back">
          <Icon name="back" />
          <span>{board.title || 'Board'}</span>
        </button>
        {aiOn && edit && view && !panel.contentLocked && aiTargetOf(view) && (
          <button className="m-ai" onClick={() => openAiGenerate(panel.id)} aria-label="Write with AI">
            ✨ AI
          </button>
        )}
        <SyncBadge />
        {canShelve && (
          <button className="m-shelve" onClick={() => setPickShelf(true)} aria-label="Add to shelf" title="Add to shelf">
            <Icon name="shelf" />
          </button>
        )}
      </div>
      {pickShelf && (
        <Sheet title="Add to shelf" onClose={() => setPickShelf(false)}>
          <div className="m-shelf-pick">
            {shelves.map((id) => (
              <button
                key={id}
                onClick={() => {
                  setPickShelf(false);
                  onBack();
                  shelveFromPhone(panel, board.panels[id]);
                }}
              >
                <span className="m-icon m-icon-shelf">
                  <Icon name="shelf" />
                </span>
                {board.panels[id].title || 'Shelf'}
              </button>
            ))}
          </div>
        </Sheet>
      )}
      <div className="mobile-panel-body">
        <div className="m-panel-top">
          <input
            className="panel-title m-panel-title"
            aria-label="Panel title"
            defaultValue={panel.title || ''}
            key={panel.title || ''}
            readOnly={!edit}
            placeholder="Untitled"
            onBlur={(e) => e.currentTarget.value !== (panel.title || '') && update({ title: e.currentTarget.value })}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          />
          {checks && (
            <div className="m-panel-progress">
              <span>
                {doneCount} of {todos.length} done
              </span>
              <span className="m-progress" aria-hidden="true">
                <span style={{ width: `${(100 * doneCount) / todos.length}%` }} />
              </span>
            </div>
          )}
        </div>
        <div className="m-panel-content" style={{ backgroundColor: panel.panelBg || undefined }}>
          {!view ? (
            <EncryptedOverlay panel={panel} state={pv.state} />
          ) : panel.contentLocked && !unlocked.has(panel.id) ? (
            <LockedOverlay
              onUnlock={() => {
                unlocked.add(panel.id);
                force((n) => n + 1);
              }}
            />
          ) : panel.type === 'shelf' ? (
            <ul className="shelf-list">
              {(panel.items || []).map((e, i) => (
                <li key={i}>
                  <span className="shelf-title">{e.title || e.panel?.title || 'Panel'}</span>
                  {edit && (
                    <button className="add-button" onClick={() => takeOffShelf(panel, i, board)}>
                      Put on board
                    </button>
                  )}
                </li>
              ))}
              {!(panel.items || []).length && <li className="m-empty">This shelf is empty.</li>}
            </ul>
          ) : Body ? (
            <Body panel={view} edit={edit} update={update} />
          ) : null}
        </div>
      </div>
    </div>
  );
}

// Phones can't drag a panel onto a shelf, so the open panel offers
// "Add to shelf" instead. Same op as dropping it on the shelf's drop box.
function shelveFromPhone(panel: Panel, shelf: Panel) {
  const original = getLayout(panel);
  dispatch({ type: 'move_to_shelf', panelId: panel.id, shelfId: shelf.id });
  toast(`Added to ${shelf.title || 'the shelf'}.`, {
    label: 'Undo',
    run: () => {
      const b = useApp.getState().board.local;
      const entries = b?.panels[shelf.id]?.items || [];
      const index = entries.findIndex((en) => shelfEntryId(en) === panel.id);
      if (index < 0) return;
      dispatch({ type: 'move_from_shelf', shelfId: shelf.id, entryIndex: index, entryId: panel.id, panel: stripMeta(panel), layout: original });
    },
  });
}
