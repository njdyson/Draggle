import { useEffect, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { BoardData, Layout, Panel } from '../types';
import { clampLayout, getLayout, maxZ, shelfEntryId, stripMeta, withFreshIds } from '../board';
import { bodyFor, listStyleOf } from '../panels/bodies';
import { docText, LIST_STYLES } from '../format2';
import { ShelfBody } from './Shelf';
import { dispatch, useApp } from '../store';
import { useView } from '../view';
import { api } from '../api';
import { toast } from './Notices';
import { toPlain } from '../html';
import { saveAsTemplate } from './Dialogs';
import { boardFormat } from '../format2';
import { decryptedView, isEncrypted } from '../crypto';
import { EncryptDialog, EncryptedOverlay, removeEncryption, usePanelView } from './Encrypted';
import { pickImage, uploadImage } from '../upload';
import { safeUrl } from '../html';
import { Icon } from './Icon';
import { openAiGenerate } from './AiDialogs';
import { widgetMenu } from './Widget';
import { aiTargetOf, useAi } from '../ai';

import { isListPanel, OperatorMenu, SendToOperatorItem, type NoteDraftReader } from './SendToOperator';

const SNAP = 8; // screen pixels
const GAP = 10; // board pixels between snapped panels
const COLOURS = ['', '#3b4252', '#5e3a3a', '#3a5e45', '#3a4a5e', '#5e553a', '#4b3a5e', '#e8e3d3', '#ffffff'];
export const unlocked = new Set<string>(); // content-locked panels opened in this tab (phone view too)

type Props = { panel: Panel; board: BoardData; edit: boolean; opacity: number };

function snapAxis(value: number, size: number, edges: number[], threshold: number): number {
  // edges: other panels' edges; try aligning our start or end to them, with or without a gap.
  let best = value;
  let bestDist = threshold;
  for (const e of edges) {
    for (const cand of size ? [e, e + GAP, e - size, e - size - GAP] : [e, e - GAP]) {
      const d = Math.abs(cand - value);
      if (d < bestDist) {
        bestDist = d;
        best = cand;
      }
    }
  }
  return best;
}

function overlap(a: Layout, b: Layout): boolean {
  return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
}

// Snaps to the edges of nearby panels, so panels placed side by side line
// up. Panels the dragged one overlaps are ignored: overlapping is allowed
// and never makes the panel jump.
export function snapLayout(l: Layout, others: Layout[], zoom: number, mode: 'move' | 'resize'): Layout {
  const t = SNAP / zoom;
  const xs: number[] = [];
  const ys: number[] = [];
  for (const o of others) {
    if (overlap(l, o)) continue;
    xs.push(o.left, o.left + o.width);
    ys.push(o.top, o.top + o.height);
  }
  if (mode === 'move') {
    return { ...l, left: snapAxis(l.left, l.width, xs, t), top: snapAxis(l.top, l.height, ys, t) };
  }
  const right = snapAxis(l.left + l.width, 0, xs, t);
  const bottom = snapAxis(l.top + l.height, 0, ys, t);
  return { ...l, width: right - l.left, height: bottom - l.top };
}

function shelfZoneAt(x: number, y: number): string | null {
  for (const el of document.elementsFromPoint(x, y)) {
    const id = (el as HTMLElement).dataset?.shelfZone;
    if (id) return id;
  }
  return null;
}

export function PanelFrame({ panel, board, edit, opacity }: Props) {
  const layout = getLayout(panel);
  const zoom = useView((s) => s.zoom);
  const setDrag = useView((s) => s.setDrag);
  const [temp, setTemp] = useState<Layout | null>(null);
  const [menu, setMenu] = useState(false);
  const noteDraft = useRef<NoteDraftReader | null>(null);
  const focusedNoteDraft = useRef<NoteDraftReader | null>(null);
  const [focused, setFocused] = useState(false);
  const [encrypting, setEncrypting] = useState(false);
  const [, force] = useState(0);
  const shown = temp || layout;
  const isShelf = panel.type === 'shelf';
  const isArea = panel.type === 'area';
  const editAreas = useView((s) => s.editAreas);
  const pv = usePanelView(panel);
  const update = pv.update;
  const view = pv.view;
  // Areas are part of the background: no buttons and click-through, unless
  // "Edit areas" is switched on in the board menu.
  if (isArea && !(edit && editAreas)) return <AreaBackdrop panel={panel} layout={layout} />;
  const locked = !!panel.contentLocked && !unlocked.has(panel.id);

  const others = () =>
    board.order.filter((id) => id !== panel.id).map((id) => getLayout(board.panels[id]));

  const bringToFront = () => {
    if (isArea) return; // areas stay behind; their order is set from the menu
    const top = maxZ(board);
    if (edit && layout.zIndex < top) dispatch({ type: 'update_layout', panelId: panel.id, layout: { zIndex: top + 1 } });
  };

  const startGesture = (e: RPointerEvent, mode: 'move' | 'resize') => {
    if (!edit || e.button !== 0) return;
    const target = e.currentTarget as HTMLElement;
    const sx = e.clientX;
    const sy = e.clientY;
    const start = layout;
    const otherLayouts = others();
    let moving = false;
    let last: Layout = start;
    let zone: string | null = null;
    const pointerId = e.pointerId;

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const dx = (ev.clientX - sx) / zoom;
      const dy = (ev.clientY - sy) / zoom;
      if (!moving) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
        moving = true;
        try {
          target.setPointerCapture(pointerId);
        } catch {
          /* ignore */
        }
        (document.activeElement as HTMLElement | null)?.blur?.();
      }
      ev.preventDefault();
      let next: Layout =
        mode === 'move'
          ? { ...start, left: start.left + dx, top: start.top + dy }
          : { ...start, width: Math.max(200, start.width + dx), height: Math.max(150, start.height + dy) };
      if (!ev.altKey) next = snapLayout(next, otherLayouts, zoom, mode);
      last = clampLayout(next);
      setTemp(last);
      if (mode === 'move' && !isShelf && !isArea) {
        zone = shelfZoneAt(ev.clientX, ev.clientY);
        const v = useView.getState();
        setDrag({ panelId: panel.id, x: v.panX + ev.clientX / zoom, y: v.panY + ev.clientY / zoom });
        document.querySelectorAll('[data-shelf-zone]').forEach((el) => el.classList.toggle('over', (el as HTMLElement).dataset.shelfZone === zone));
      }
    };

    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setDrag(null);
      if (!moving) return;
      if (zone) {
        setTemp(null);
        shelve(panel, zone, start);
        return;
      }
      let final = last;
      if (mode === 'move') final = clearOfShelves(final, board, panel.id);
      const top = maxZ(board);
      dispatch({
        type: 'update_layout',
        panelId: panel.id,
        layout: { left: final.left, top: final.top, width: final.width, height: final.height, zIndex: isArea || layout.zIndex >= top ? layout.zIndex : top + 1 },
      });
      // Keep showing the dragged position until the store has it.
      requestAnimationFrame(() => setTemp(null));
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const Body = view ? bodyFor(view) : undefined;
  const bg = panel.panelBg || undefined;

  return (
    <div
      className={`panel panel-${panel.type} ${temp ? 'dragging' : ''} ${isArea ? 'area-editing' : ''}`}
      data-panel-id={panel.id}
      data-testid={`panel-${panel.id}`}
      style={{
        left: shown.left,
        top: shown.top,
        width: shown.width,
        height: shown.height,
        zIndex: temp ? 100000 : isArea ? 0 : shown.zIndex,
        // Opacity applies to the panel's background only, so text stays crisp.
        ...(isArea
          ? areaBackground(panel)
          : { backgroundColor: panel.type === 'image' && !bg ? undefined : `color-mix(in srgb, ${bg || 'var(--panel)'} ${Math.round(Math.min(1, Math.max(0.3, opacity)) * 100)}%, transparent)` }),
        ...(bg ? { ['--row-bg' as string]: bg } : {}),
      }}
      onPointerDownCapture={(e) => {
        if (e.button === 0 && !(e.target as HTMLElement).closest('.panel-menu')) bringToFront();
      }}
    >
      <div className="panel-head">
        <span className="grip" title={edit ? 'Drag to move' : undefined} onPointerDown={(e) => startGesture(e, 'move')} aria-hidden>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3" />
          </svg>
        </span>
        <input
          className="panel-title"
          defaultValue={panel.title || ''}
          key={panel.title || ''}
          readOnly={!edit}
          aria-label="Panel title"
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          onBlur={(e) => {
            const v = e.currentTarget.value;
            if (v !== (panel.title || '')) update({ title: v });
          }}
        />
        {!isShelf && !isArea && (
          <button className="panel-expand-button" aria-label="Open full screen" title="Open full screen" onClick={() => setFocused(true)}>
            ⤢
          </button>
        )}
        <button className="panel-menu-button" aria-label="Panel menu" onPointerDown={(e) => e.stopPropagation()} onClick={() => setMenu(!menu)}>
          ⋯
        </button>
        {menu && <PanelMenu panel={panel} view={view} board={board} edit={edit} canSend={!!view && !locked && (panel.type === 'note' || isListPanel(panel))} getNoteDraft={() => noteDraft.current?.() ?? {}} close={() => setMenu(false)} update={update} encrypt={() => setEncrypting(true)} />}
      </div>
      <div className="panel-body">
        {isArea ? null : !view ? (
          <EncryptedOverlay panel={panel} state={pv.state} />
        ) : locked ? (
          <LockedOverlay
            onUnlock={() => {
              unlocked.add(panel.id);
              force((n) => n + 1);
            }}
          />
        ) : isShelf ? (
          <ShelfBody panel={panel} board={board} edit={edit} />
        ) : Body ? (
          <Body panel={view} edit={edit} update={update} noteDraft={noteDraft} />
        ) : (
          <div className="unknown">This panel type ({panel.type}) is not supported yet.</div>
        )}
      </div>
      {edit && <div className="resize-handle" onPointerDown={(e) => startGesture(e, 'resize')} aria-hidden />}
      {focused && Body && view && !locked && (
        <FocusView panel={view} edit={edit} update={update} close={() => setFocused(false)}
          menu={(panel.type === 'note' || isListPanel(panel)) && <OperatorMenu panel={view} getDraft={() => focusedNoteDraft.current?.() ?? {}} />}>
          <Body panel={view} edit={edit} update={update} noteDraft={focusedNoteDraft} />
        </FocusView>
      )}
      {encrypting && <EncryptDialog panel={panel} board={board} close={() => setEncrypting(false)} />}
    </div>
  );
}

// One panel, large and centred over the board, for focused editing.
function FocusView({ panel, edit, update, close, children, menu }: { panel: Panel; edit: boolean; update: (f: Partial<Panel>) => void; close: () => void; children: ReactNode; menu?: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        (document.activeElement as HTMLElement | null)?.blur?.();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);
  return createPortal(
    <div
      className="focus-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          (document.activeElement as HTMLElement | null)?.blur?.();
          close();
        }
      }}
    >
      <div className={`focus-panel panel-${panel.type}`} role="dialog" aria-label={panel.title || 'Panel'} style={{ backgroundColor: panel.panelBg || undefined }}>
        <div className="focus-head">
          <input
            className="panel-title"
            defaultValue={panel.title || ''}
            key={panel.title || ''}
            readOnly={!edit}
            aria-label="Panel title"
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            onBlur={(e) => {
              const v = e.currentTarget.value;
              if (v !== (panel.title || '')) update({ title: v });
            }}
          />
          <button
            className="panel-expand-button"
            aria-label="Back to the board"
            title="Back to the board (Esc)"
            onClick={() => {
              (document.activeElement as HTMLElement | null)?.blur?.();
              close();
            }}
          >
            ⤡
          </button>
          {menu}
        </div>
        <div className="focus-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

// A panel dropped over a shelf (outside its drop zone) goes beside it,
// never hidden underneath.
function clearOfShelves(l: Layout, board: BoardData, selfId: string): Layout {
  for (const id of board.order) {
    const p = board.panels[id];
    if (id === selfId || p.type !== 'shelf') continue;
    const s = getLayout(p);
    const overlaps = l.left < s.left + s.width && l.left + l.width > s.left && l.top < s.top + s.height && l.top + l.height > s.top;
    if (overlaps) return clampLayout({ ...l, left: s.left + s.width + GAP });
  }
  return l;
}

function shelve(panel: Panel, shelfId: string, original: Layout) {
  dispatch({ type: 'move_to_shelf', panelId: panel.id, shelfId });
  toast(`Added to shelf.`, {
    label: 'Undo',
    run: () => {
      const b = useApp.getState().board.local;
      const shelf = b?.panels[shelfId];
      const entries = shelf?.items || [];
      const index = entries.findIndex((en) => shelfEntryId(en) === panel.id);
      if (index < 0) return;
      dispatch({ type: 'move_from_shelf', shelfId, entryIndex: index, entryId: panel.id, panel: stripMeta(panel), layout: original });
    },
  });
}

function PanelMenu({
  panel: raw,
  view,
  board,
  edit,
  canSend,
  getNoteDraft,
  close,
  update,
  encrypt,
}: {
  panel: Panel;
  view: Panel | null;
  board: BoardData;
  edit: boolean;
  canSend: boolean;
  getNoteDraft: NoteDraftReader;
  close: () => void;
  update: (f: Partial<Panel>) => void;
  encrypt: () => void;
}) {
  // Content actions work on the decrypted view; while an encrypted panel is
  // locked only the actions that do not touch its content are offered.
  const panel = view || raw;
  const open = !!view;
  const enc = isEncrypted(raw);
  const ref = useRef<HTMLDivElement>(null);
  const boards = useApp((s) => s.boards);
  const currentBoard = useApp((s) => s.board.boardId);
  const [moveOpen, setMoveOpen] = useState(false);
  const aiOn = useAi((s) => !!s.status?.configured);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [close]);

  const item = (label: string, run: () => void, danger = false): ReactNode => (
    <button
      className={danger ? 'danger' : ''}
      onClick={() => {
        run();
        close();
      }}
    >
      {label}
    </button>
  );

  const l = getLayout(panel);
  return (
    <div className="panel-menu menu" ref={ref} onPointerDown={(e) => e.stopPropagation()}>
      {open && item('Copy as text', () => void navigator.clipboard?.writeText(panelText(panel)))}
      {canSend && <SendToOperatorItem panel={panel} getDraft={getNoteDraft} close={close} />}
      {edit && (
        <>
          {aiOn && open && !panel.contentLocked && aiTargetOf(panel) &&
            item(
              panel.type === 'image' ? 'Generate image with AI…' : panel.type === 'widget' ? (panel.widgetHtml ? 'Change widget with AI…' : 'Build widget with AI…') : 'Write with AI…',
              () => openAiGenerate(panel.id),
            )}
          {open && panel.type === 'widget' && !panel.contentLocked && <WidgetMenuItems panel={panel} update={update} item={item} />}
          {item('Duplicate', () =>
            dispatch({
              type: 'create_panel',
              panel: { ...withFreshIds(raw), title: `${panel.title || ''} copy`.trim(), layoutDesktop: { ...l, left: l.left + 30, top: l.top + 30, zIndex: maxZ(board) + 1 } },
            }),
          )}
          {panel.type !== 'shelf' && panel.type !== 'area' && item('Save as template', () => void saveAsTemplate(raw))}
          {panel.type === 'area' && <AreaMenuItems panel={panel} board={board} update={update} item={item} />}
          {open && typeof panel.style === 'string' && (
            <div className="menu-styles" role="group" aria-label="List style">
              {LIST_STYLES.map((st) => (
                <button key={st.style} className={panel.style === st.style ? 'current' : ''} onClick={() => (update({ style: st.style }), close())}>
                  {st.label}
                </button>
              ))}
            </div>
          )}
          {open && panel.type === 'list' && !panel.style && item(panel.listStyle === 'unordered' ? 'Numbered list' : 'Bulleted list', () => update({ listStyle: panel.listStyle === 'unordered' ? 'ordered' : 'unordered' }))}
          {open && listStyleOf(panel) === 'checklist' && (panel.type === 'checklist' || panel.type === 'list') && item('Remove completed', () => update({ todos: (panel.todos || []).filter((t) => !t.checked) }))}
          {open && (panel.type === 'process' || panel.style === 'process') && item(panel.showNumbers === false ? 'Show numbers' : 'Hide numbers', () => update({ showNumbers: panel.showNumbers === false }))}
          {open && panel.type === 'image' && item(panel.hideUrl ? 'Show image address' : 'Hide image address', () => update({ hideUrl: !panel.hideUrl }))}
          {open && panel.type === 'image' && item(panel.hideCaption ? 'Show caption' : 'Hide caption', () => update({ hideCaption: !panel.hideCaption }))}
          {open && panel.type === 'video' && item(panel.hideCaption ? 'Show notes' : 'Hide notes', () => update({ hideCaption: !panel.hideCaption }))}
          {panel.type !== 'shelf' && panel.type !== 'area' && item(panel.contentLocked ? 'Unlock content' : 'Lock content', () => update({ contentLocked: !panel.contentLocked }))}
          {panel.type !== 'shelf' && panel.type !== 'area' && !enc && boardFormat(board) >= 2 && item('Encrypt contents…', encrypt)}
          {enc && open && item('Remove encryption', () => removeEncryption(raw))}
          <div className="menu-swatches">
            {COLOURS.map((c) => (
              <button
                key={c || 'none'}
                title={c ? c : 'Default colour'}
                className={`swatch ${c ? '' : 'swatch-none'}`}
                style={{ background: c || undefined }}
                onClick={() => {
                  update({ panelBg: c });
                  close();
                }}
              />
            ))}
          </div>
          {panel.type !== 'shelf' && (
            <button onClick={() => setMoveOpen(!moveOpen)}>Move to board ▸</button>
          )}
          {moveOpen && (
            <div className="submenu">
              {boards
                .filter((b) => b.id !== currentBoard && (Number(b.is_owner) === 1 || Number(b.is_shared) === 1))
                .map((b) => (
                  <button
                    key={b.id}
                    onClick={() => {
                      dispatch({ type: 'move_to_board', panelId: panel.id, targetBoardId: b.id });
                      toast(`Moved to "${b.title}".`);
                      close();
                    }}
                  >
                    {b.title || 'Untitled'}
                  </button>
                ))}
            </div>
          )}
          {panel.type !== 'shelf' &&
            panel.type !== 'area' &&
            item('Archive panel', () => {
              dispatch({ type: 'archive_panel', panelId: panel.id });
              toast(`Archived "${panel.title || 'panel'}". Find it under Archive in the board menu.`);
            })}
          {item(
            'Delete panel',
            () => {
              if (window.confirm(`Delete "${panel.title || 'this panel'}"?`)) dispatch({ type: 'delete_panel', panelId: panel.id });
            },
            true,
          )}
        </>
      )}
    </div>
  );
}

export function LockedOverlay({ onUnlock }: { onUnlock: () => void }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  return (
    <form
      className="locked"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await api.verifyPassword(pw);
          onUnlock();
        } catch {
          setErr('Wrong password');
        }
      }}
    >
      <div className="lock-title"><Icon name="lock" className="ico" /> Content locked</div>
      <input type="password" placeholder="Your password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" />
      <button type="submit">Unlock</button>
      {err && <div className="error">{err}</div>}
    </form>
  );
}

export function panelText(raw: Panel): string {
  const p = decryptedView(raw) || raw; // a locked encrypted panel gives its title only
  const lines: string[] = [p.title || ''];
  const style = p.todos ? listStyleOf(p) : null;
  if (p.todos)
    p.todos.forEach((t, i) =>
      lines.push(
        `${style === 'checklist' ? (t.checked ? '[x] ' : '[ ] ') : style === 'bullets' ? '- ' : `${i + 1}. `}${toPlain(t.text)}${t.time ? ` (${t.time})` : ''}${t.description ? ` - ${t.description}` : ''}`,
      ),
    );
  if (p.content && p.type === 'note') lines.push(toPlain(p.content));
  if (p.doc) lines.push(docText(p.doc));
  if (Array.isArray(p.columns) && Array.isArray(p.rows)) {
    const cols = p.columns;
    if (cols.some((c) => c.name)) lines.push(cols.map((c) => c.name).join('\t'));
    for (const r of p.rows) lines.push(cols.map((c) => r.cells[c.id] || '').join('\t'));
  } else if (p.type === 'table' && p.content) lines.push(toPlain(p.content));
  if (p.steps) p.steps.forEach((s, i) => lines.push(`${i + 1}. ${s.text || ''}${s.time ? ` (${s.time})` : ''}${s.description ? ` - ${s.description}` : ''}`));
  if (p.qa) p.qa.forEach((q) => lines.push(`Q: ${q.question || ''}\nA: ${q.answer || ''}`));
  if (p.links) p.links.forEach((l) => lines.push(`${l.title || ''} ${l.url || ''}`.trim()));
  if (p.type === 'image') lines.push(p.url || '');
  if (Array.isArray(p.videos)) p.videos.forEach((v) => lines.push(`${v.title || ''} ${v.url || ''}`.trim()));
  if (p.type === 'video' && p.caption) lines.push(toPlain(p.caption));
  return lines.filter(Boolean).join('\n');
}

// How an Area looks: a tint of its colour, or its image.
function areaBackground(panel: Panel): Record<string, string | undefined> {
  const src = safeUrl(panel.url);
  const colour = panel.panelBg || '#3a4a5e';
  return {
    backgroundColor: `color-mix(in srgb, ${colour} 45%, transparent)`,
    backgroundImage: src ? `url("${src.replace(/["\\]/g, '')}")` : undefined,
    backgroundSize: panel.fit === 'contain' ? 'contain' : 'cover',
    backgroundPosition: 'center',
    backgroundRepeat: 'no-repeat',
  };
}

// A locked Area: drawn behind everything and ignores the mouse, so the board
// can be panned and panels placed on top of it.
function AreaBackdrop({ panel, layout }: { panel: Panel; layout: Layout }) {
  return (
    <div
      className="area"
      data-panel-id={panel.id}
      data-testid={`panel-${panel.id}`}
      style={{ left: layout.left, top: layout.top, width: layout.width, height: layout.height, zIndex: 0, ...areaBackground(panel) }}
    >
      {panel.title && <div className="area-label">{panel.title}</div>}
    </div>
  );
}

function AreaMenuItems({ panel, board, update, item }: { panel: Panel; board: BoardData; update: (f: Partial<Panel>) => void; item: (label: string, run: () => void) => ReactNode }) {
  const areas = board.order.filter((id) => board.panels[id].type === 'area');
  const zs = areas.map((id) => getLayout(board.panels[id]).zIndex);
  const z = getLayout(panel).zIndex;
  return (
    <>
      {item(panel.url ? 'Change image…' : 'Add an image…', async () => {
        const file = await pickImage();
        if (!file) return;
        toast('Uploading…');
        const url = await uploadImage(file);
        if (url) update({ url });
      })}
      {panel.url && item(panel.fit === 'contain' ? 'Image: fill the area' : 'Image: show it whole', () => update({ fit: panel.fit === 'contain' ? 'cover' : 'contain' }))}
      {panel.url && item('Remove image', () => update({ url: '' }))}
      {areas.length > 1 && z < Math.max(...zs) && item('Bring forward (above other areas)', () => dispatch({ type: 'update_layout', panelId: panel.id, layout: { zIndex: Math.max(...zs) + 1 } }))}
      {areas.length > 1 && z > Math.min(...zs) && item('Send back (behind other areas)', () => dispatch({ type: 'update_layout', panelId: panel.id, layout: { zIndex: Math.min(...zs) - 1 } }))}
    </>
  );
}

function WidgetMenuItems({ panel, update, item }: { panel: Panel; update: (f: Partial<Panel>) => void; item: (label: string, run: () => void) => ReactNode }) {
  const m = widgetMenu(panel, update);
  return (
    <>
      {item('Linked data…', m.linkData)}
      {item(panel.widgetHtml ? 'Edit widget HTML…' : 'Paste widget HTML…', m.editHtml)}
      {m.exportFile && item('Export widget (.html)', m.exportFile)}
      {m.resetData && item('Clear widget data', m.resetData)}
    </>
  );
}
