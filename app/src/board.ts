import type { BoardData, Layout, Op, Panel, ShelfEntry, Subtask, Todo } from './types';

export const BOARD_MAX = 20000;
const LAYOUT_KEYS = ['layoutDesktop', 'location', 'size', 'zIndex', 'layout'];

// Same rules as the old app's getItemLayoutForMode (persistence.js).
export function getLayout(p: Panel): Layout {
  const d = p.layoutDesktop || {};
  const num = (v: unknown, f: number) => (typeof v === 'number' && isFinite(v) ? v : f);
  return {
    left: num(d.left, num(p.location?.left, 0)),
    top: num(d.top, num(p.location?.top, 0)),
    width: num(d.width, num(p.size?.width, 400)),
    height: num(d.height, num(p.size?.height, 300)),
    zIndex: num(d.zIndex, num(p.zIndex, 0)),
  };
}

export function clampLayout(l: Layout): Layout {
  const r = (v: number) => Math.round(v);
  return {
    left: Math.max(0, Math.min(BOARD_MAX, r(l.left))),
    top: Math.max(0, Math.min(BOARD_MAX, r(l.top))),
    width: Math.max(80, Math.min(BOARD_MAX, r(l.width))),
    height: Math.max(40, Math.min(BOARD_MAX, r(l.height))),
    zIndex: r(l.zIndex),
  };
}

export function withLayout(p: Panel, partial: Partial<Layout>): Panel {
  const next = clampLayout({ ...getLayout(p), ...definedOnly(partial) });
  return {
    ...p,
    layoutDesktop: next,
    location: { top: next.top, left: next.left },
    size: { width: next.width, height: next.height },
    zIndex: next.zIndex,
  };
}

function definedOnly<T extends object>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(o)) if (typeof v === 'number' && isFinite(v)) (out as Record<string, unknown>)[k] = v;
  return out;
}

export function stripMeta(p: Panel): Panel {
  const out: Panel = { ...p };
  for (const k of Object.keys(out)) if (k.startsWith('_')) delete out[k];
  return out;
}

export function contentFields(fields: Partial<Panel>): Partial<Panel> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (k === 'id' || k.startsWith('_') || LAYOUT_KEYS.includes(k)) continue;
    out[k] = v;
  }
  return out as Partial<Panel>;
}

export function fromItems(title: string, settings: BoardData['settings'], items: Panel[]): BoardData {
  const panels: Record<string, Panel> = {};
  const order: string[] = [];
  for (const it of items) {
    if (!it || typeof it !== 'object' || typeof it.id !== 'string' || panels[it.id]) continue;
    panels[it.id] = it;
    order.push(it.id);
  }
  return { title, settings: settings || {}, panels, order };
}

function addPanel(b: BoardData, p: Panel): BoardData {
  if (b.panels[p.id]) return b;
  return { ...b, panels: { ...b.panels, [p.id]: p }, order: [...b.order, p.id] };
}

function removePanel(b: BoardData, id: string): BoardData {
  if (!b.panels[id]) return b;
  const panels = { ...b.panels };
  delete panels[id];
  return { ...b, panels, order: b.order.filter((x) => x !== id) };
}

function putPanel(b: BoardData, p: Panel): BoardData {
  if (!b.panels[p.id]) return addPanel(b, p);
  return { ...b, panels: { ...b.panels, [p.id]: p } };
}

export function shelfEntryId(e: ShelfEntry): string | undefined {
  return e.panel?.id || e.panel?.item?.id || e.note?.id || e.process?.id;
}

// Applies one operation locally, mirroring sync.php (without conflicts or
// tombstones). Used for the optimistic view and to replay unsent operations
// on top of newer server state.
export function applyOp(b: BoardData, op: Op): BoardData {
  switch (op.type) {
    case 'create_panel':
      return addPanel(b, withLayout(stripMeta(op.panel), {}));
    case 'update_content': {
      const p = b.panels[op.panelId];
      if (!p) return b;
      // A field sent as null is removed (used when a panel changes shape).
      const next: Record<string, unknown> = { ...p, ...contentFields(op.fields) };
      for (const [k, v] of Object.entries(op.fields)) if (v === null) delete next[k];
      return putPanel(b, next as Panel);
    }
    case 'update_layout': {
      const p = b.panels[op.panelId];
      if (!p) return b;
      return putPanel(b, withLayout(p, op.layout));
    }
    case 'delete_panel':
      return removePanel(b, op.panelId);
    case 'update_board': {
      let next = b;
      if (typeof op.title === 'string') next = { ...next, title: op.title };
      if (op.settings) next = { ...next, settings: { ...next.settings, ...op.settings } };
      return next;
    }
    case 'move_to_shelf': {
      const p = b.panels[op.panelId];
      const shelf = b.panels[op.shelfId];
      if (!p || !shelf || shelf.type !== 'shelf' || p.type === 'shelf') return b;
      const item = { ...stripMeta(p), lastShelfId: op.shelfId };
      const entry: ShelfEntry = {
        kind: 'panel',
        title: p.title || p.type,
        panel: { id: p.id, type: p.type, title: p.title || '', layout: getLayout(p), item },
      };
      const next = putPanel(b, { ...shelf, items: [...(shelf.items || []), entry] });
      return removePanel(next, op.panelId);
    }
    case 'move_from_shelf': {
      const shelf = b.panels[op.shelfId];
      if (!shelf || b.panels[op.panel.id]) return b;
      const entries = [...(shelf.items || [])];
      const entry = entries[op.entryIndex];
      if (!entry || (op.entryId && shelfEntryId(entry) !== op.entryId)) return b;
      entries.splice(op.entryIndex, 1);
      const next = putPanel(b, { ...shelf, items: entries });
      return addPanel(next, withLayout(stripMeta(op.panel), op.layout || {}));
    }
    // With intoItemId the item becomes a subitem of that item instead of
    // taking a place of its own.
    case 'move_item': {
      const from = b.panels[op.fromPanelId];
      const to = b.panels[op.toPanelId];
      if (!from?.todos || !to?.todos) return b;
      const pos = from.todos.findIndex((t) => t.id === op.itemId);
      if (pos < 0) return b;
      const moved = from.todos[pos];
      const fromTodos = from.todos.filter((_, i) => i !== pos);
      let next = putPanel(b, { ...from, todos: fromTodos });
      const target = next.panels[op.toPanelId];
      const toTodos = [...(target.todos || [])];
      if (op.intoItemId) {
        const nested = nestTodo(toTodos, moved, op.intoItemId);
        return nested ? putPanel(next, { ...target, todos: nested }) : b;
      }
      const at = typeof op.toIndex === 'number' ? Math.max(0, Math.min(toTodos.length, op.toIndex)) : toTodos.length;
      toTodos.splice(at, 0, moved);
      next = putPanel(next, { ...target, todos: toTodos });
      return next;
    }
    case 'move_to_board':
    case 'archive_panel':
      return removePanel(b, op.panelId);
    case 'restore_archive':
      return b; // the server sends the restored panel back
  }
  return b;
}

// Adds `moved` to the end of item `intoId`'s subitems. Lists are two levels
// deep, so subitems of `moved` follow it as subitems of the same item.
// sync.php does the same for move_item. Null when `intoId` is not there.
export function nestTodo(todos: Todo[], moved: Todo, intoId: string): Todo[] | null {
  if (!todos.some((t) => t.id === intoId)) return null;
  const { subtasks, ...item } = moved;
  const added: Subtask[] = [item, ...(Array.isArray(subtasks) ? subtasks : [])];
  return todos.map((t) => (t.id === intoId ? { ...t, subtasks: [...(Array.isArray(t.subtasks) ? t.subtasks : []), ...added] } : t));
}

// Merges server panels into a board: a panel is replaced only by a copy at
// the same or a newer revision.
export function mergeServerPanels(b: BoardData, panels: Panel[], deleted: string[]): BoardData {
  let next = b;
  for (const p of panels) {
    const cur = next.panels[p.id];
    if (cur && (cur._rev ?? 0) > (p._rev ?? 0)) continue;
    next = putPanel(next, p);
  }
  for (const id of deleted) next = removePanel(next, id);
  return next;
}

export function maxZ(b: BoardData): number {
  let z = 0;
  for (const id of b.order) z = Math.max(z, getLayout(b.panels[id]).zIndex);
  return z;
}

export function boardExtent(b: BoardData): { width: number; height: number } {
  let width = 0;
  let height = 0;
  for (const id of b.order) {
    const l = getLayout(b.panels[id]);
    width = Math.max(width, l.left + l.width);
    height = Math.max(height, l.top + l.height);
  }
  return { width, height };
}

export function newId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

// Fresh ids for a copied panel and everything inside it, so a template or
// duplicate never shares item ids with the original.
export function withFreshIds(p: Panel): Panel {
  const fresh = (prefix: string) => newId(prefix);
  const out: Panel = { ...stripMeta(p), id: fresh(p.type === 'qna' ? 'qna' : p.type || 'panel') };
  delete out.lastShelfId;
  if (Array.isArray(p.todos)) {
    out.todos = p.todos.map((t) => ({
      ...t,
      id: fresh('todo'),
      subtasks: Array.isArray(t.subtasks) ? t.subtasks.map((s) => ({ ...s, id: fresh('subtask') })) : t.subtasks,
    }));
  }
  if (Array.isArray(p.steps)) out.steps = p.steps.map((s) => ({ ...s, id: fresh('step') }));
  if (Array.isArray(p.qa)) out.qa = p.qa.map((q) => ({ ...q, id: fresh('qa') }));
  if (Array.isArray(p.links)) out.links = p.links.map((l) => ({ ...l, id: fresh('link') }));
  return out;
}
