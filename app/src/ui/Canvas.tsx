import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import type { BoardData } from '../types';
import { boardExtent, getLayout, maxZ, BOARD_MAX } from '../board';
import { PanelFrame } from './PanelFrame';
import { useView, MAX_ZOOM, MIN_ZOOM } from '../view';
import { dispatch } from '../store';
import { blankFor, panelTypesFor } from '../panels/bodies';

type Props = { board: BoardData; edit: boolean };

export function addPanelAt(type: string, board: BoardData, x: number, y: number) {
  const p = blankFor(type, board);
  // Cascade so a new panel never lands exactly on top of another.
  for (let i = 0; i < 50; i++) {
    const taken = board.order.some((id) => {
      const l = getLayout(board.panels[id]);
      return Math.abs(l.left - x) < 20 && Math.abs(l.top - y) < 20;
    });
    if (!taken) break;
    x += 30;
    y += 30;
  }
  const width = type === 'shelf' ? 320 : type === 'note' ? 420 : type === 'area' ? 640 : 380;
  const height = type === 'shelf' ? 420 : type === 'area' ? 420 : 320;
  if (type === 'area') useView.getState().setEditAreas(true);
  dispatch({
    type: 'create_panel',
    panel: { ...p, layoutDesktop: { left: Math.max(0, Math.round(x)), top: Math.max(0, Math.round(y)), width, height, zIndex: maxZ(board) + 1 } },
  });
  return p.id;
}

function areasFirst(board: BoardData): string[] {
  const areas = board.order.filter((id) => board.panels[id].type === 'area');
  areas.sort((a, b) => getLayout(board.panels[a]).zIndex - getLayout(board.panels[b]).zIndex);
  return [...areas, ...board.order.filter((id) => board.panels[id].type !== 'area')];
}

export function fitToWindow(board: BoardData, vw: number, vh: number) {
  const ext = boardExtent(board);
  if (!ext.width || !ext.height) {
    useView.getState().setView({ zoom: 1, panX: 0, panY: 0 });
    return;
  }
  const zoom = Math.min(1, (vw - 40) / ext.width, (vh - 40) / ext.height);
  useView.getState().setView({ zoom, panX: -20 / zoom, panY: -20 / zoom });
}

export function Canvas({ board, edit }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const { zoom, panX, panY, setView, editAreas, setEditAreas } = useView();
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  const [menu, setMenu] = useState<{ x: number; y: number; bx: number; by: number } | null>(null);
  const space = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !isTyping()) {
        space.current = true;
        ref.current?.classList.add('space-pan');
        e.preventDefault();
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        space.current = false;
        ref.current?.classList.remove('space-pan');
      }
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  // Wheel: Ctrl/Cmd (and trackpad pinch) zooms around the pointer; plain
  // scrolling pans, unless it is inside a panel that can scroll itself.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const v = useView.getState();
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const px = e.clientX - rect.left;
        const py = e.clientY - rect.top;
        const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.zoom * Math.exp(-e.deltaY * 0.0015)));
        const bx = v.panX + px / v.zoom;
        const by = v.panY + py / v.zoom;
        v.setView({ zoom: next, panX: bx - px / next, panY: by - py / next });
        return;
      }
      if (scrollsInside(e.target as HTMLElement, e.deltaX, e.deltaY)) return;
      e.preventDefault();
      const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
      const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
      v.setView({ panX: clampPan(v.panX + dx / v.zoom), panY: clampPan(v.panY + dy / v.zoom) });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const startPan = (e: RPointerEvent) => {
    const onEmpty = e.target === ref.current || (e.target as HTMLElement).classList.contains('world');
    if (!(onEmpty || space.current) || (e.button !== 0 && e.button !== 1)) return;
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur?.();
    const sx = e.clientX;
    const sy = e.clientY;
    const start = useView.getState();
    const el = ref.current!;
    el.setPointerCapture(e.pointerId);
    el.classList.add('panning');
    const move = (ev: PointerEvent) => {
      setView({ panX: clampPan(start.panX - (ev.clientX - sx) / start.zoom), panY: clampPan(start.panY - (ev.clientY - sy) / start.zoom) });
    };
    const up = () => {
      el.classList.remove('panning');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  // Edge markers: panels entirely outside the visible area, per side.
  const visible = { left: panX, top: panY, right: panX + size.w / zoom, bottom: panY + size.h / zoom };
  const hidden = { left: [] as string[], right: [] as string[], top: [] as string[], bottom: [] as string[] };
  for (const id of board.order) {
    if (board.panels[id].type === 'area') continue; // backgrounds, not content
    const l = getLayout(board.panels[id]);
    if (l.left + l.width < visible.left) hidden.left.push(id);
    else if (l.left > visible.right) hidden.right.push(id);
    else if (l.top + l.height < visible.top) hidden.top.push(id);
    else if (l.top > visible.bottom) hidden.bottom.push(id);
  }
  const goTo = (ids: string[]) => {
    // Pan to the nearest hidden panel on that side, keeping the zoom.
    const cx = (visible.left + visible.right) / 2;
    const cy = (visible.top + visible.bottom) / 2;
    let best = ids[0];
    let bestD = Infinity;
    for (const id of ids) {
      const l = getLayout(board.panels[id]);
      const d = Math.hypot(l.left + l.width / 2 - cx, l.top + l.height / 2 - cy);
      if (d < bestD) {
        bestD = d;
        best = id;
      }
    }
    const l = getLayout(board.panels[best]);
    setView({ panX: clampPan(l.left + l.width / 2 - size.w / zoom / 2), panY: clampPan(l.top + Math.min(l.height, size.h / zoom) / 2 - size.h / zoom / 2) });
  };

  const opacity = typeof board.settings.opacity === 'number' ? board.settings.opacity : Number(board.settings.opacity) || 0.9;

  return (
    <div
      ref={ref}
      className="viewport"
      data-testid="viewport"
      onPointerDown={startPan}
      onContextMenu={(e) => {
        const onEmpty = e.target === ref.current || (e.target as HTMLElement).classList.contains('world');
        if (!onEmpty || !edit) return;
        e.preventDefault();
        const rect = ref.current!.getBoundingClientRect();
        setMenu({ x: e.clientX - rect.left, y: e.clientY - rect.top, bx: panX + (e.clientX - rect.left) / zoom, by: panY + (e.clientY - rect.top) / zoom });
      }}
    >
      <div
        className="world"
        style={{
          transform: `scale(${zoom}) translate(${-panX}px, ${-panY}px)`,
          fontSize: board.settings.fontSize ? `${board.settings.fontSize}px` : undefined,
        }}
      >
        {/* Areas first, so they always sit behind every other panel. */}
        {areasFirst(board).map((id) => (
          <PanelFrame key={id} panel={board.panels[id]} board={board} edit={edit} opacity={opacity} />
        ))}
      </div>
      {edit && editAreas && (
        <div className="areas-editing" role="status">
          Editing areas
          <button onClick={() => setEditAreas(false)} data-testid="lock-areas">
            Done
          </button>
        </div>
      )}
      {hidden.left.length > 0 && (
        <button className="edge edge-left" onClick={() => goTo(hidden.left)} title="Panels to the left">
          ← {hidden.left.length}
        </button>
      )}
      {hidden.right.length > 0 && (
        <button className="edge edge-right" onClick={() => goTo(hidden.right)} title="Panels to the right">
          {hidden.right.length} →
        </button>
      )}
      {hidden.top.length > 0 && (
        <button className="edge edge-top" onClick={() => goTo(hidden.top)} title="Panels above">
          ↑ {hidden.top.length}
        </button>
      )}
      {hidden.bottom.length > 0 && (
        <button className="edge edge-bottom" onClick={() => goTo(hidden.bottom)} title="Panels below">
          ↓ {hidden.bottom.length}
        </button>
      )}
      {menu && (
        <div className="menu canvas-menu" style={{ left: menu.x, top: menu.y }} onPointerDown={(e) => e.stopPropagation()}>
          <div className="menu-label">New panel</div>
          {panelTypesFor(board).map((t) => (
            <button
              key={t.type}
              onClick={() => {
                addPanelAt(t.type, board, menu.bx, menu.by);
                setMenu(null);
              }}
            >
              {t.label}
            </button>
          ))}
          <button onClick={() => setMenu(null)}>Cancel</button>
        </div>
      )}
      {menu && <div className="menu-backdrop" onPointerDown={() => setMenu(null)} />}
    </div>
  );
}

function clampPan(v: number) {
  return Math.max(-2000, Math.min(BOARD_MAX, v));
}

function isTyping() {
  const el = document.activeElement as HTMLElement | null;
  return !!el && (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT');
}

function scrollsInside(target: HTMLElement | null, dx: number, dy: number): boolean {
  let el: HTMLElement | null = target;
  while (el && !el.classList.contains('viewport')) {
    const style = getComputedStyle(el);
    const canY = /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight;
    const canX = /(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth;
    if (canY && dy !== 0) {
      if ((dy < 0 && el.scrollTop > 0) || (dy > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1)) return true;
    }
    if (canX && dx !== 0) {
      if ((dx < 0 && el.scrollLeft > 0) || (dx > 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1)) return true;
    }
    el = el.parentElement;
  }
  return false;
}
