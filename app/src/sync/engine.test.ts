import { describe, expect, it, vi, beforeEach } from 'vitest';
import { SyncEngine, type EngineState } from './engine';
import { ApiError, type PostResponse, type SyncResponse } from '../api';
import { applyOp, fromItems } from '../board';
import type { BoardData, Op, Panel } from '../types';
import { outboxKey, enqueue } from './outbox';

// A tiny in-memory stand-in for sync.php: applies ops with applyOp and
// stamps revisions, so the engine can be tested without PHP.
class FakeServer {
  board: BoardData;
  rev = 1;
  resetRev = 1;
  deleted: Record<string, number> = {};
  seen = new Set<string>();
  offline = false;
  calls: Op[][] = [];
  constructor(items: Panel[]) {
    this.board = fromItems('Test', {}, items.map((p) => ({ ...p, _rev: 1 })));
  }
  async loadBoard(_id: string, since?: number): Promise<SyncResponse> {
    if (this.offline) throw new TypeError('Failed to fetch');
    const base = { boardId: 'b', rev: this.rev, title: this.board.title, settings: this.board.settings, access: { edit: true, owner: true } };
    if (since === undefined || since < this.resetRev) {
      return { ...base, full: true, items: this.board.order.map((id) => this.board.panels[id]) };
    }
    return {
      ...base,
      full: false,
      panels: this.board.order.map((id) => this.board.panels[id]).filter((p) => (p._rev ?? 0) > since),
      deleted: Object.entries(this.deleted).filter(([, r]) => r > since).map(([id]) => id),
    };
  }
  async sendOps(_id: string, _client: string, ops: Op[]): Promise<PostResponse> {
    if (this.offline) throw new TypeError('Failed to fetch');
    this.calls.push(ops);
    const newRev = this.rev + 1;
    const before = new Set(this.board.order);
    const results = ops.map((op) => {
      if (this.seen.has(op.opId)) return { opId: op.opId, status: 'duplicate' as const };
      this.seen.add(op.opId);
      this.board = applyOp(this.board, op);
      return { opId: op.opId, status: 'applied' as const, rev: newRev };
    });
    this.rev = newRev;
    const touched: Panel[] = [];
    for (const id of this.board.order) {
      const p = { ...this.board.panels[id], _rev: newRev };
      this.board.panels[id] = p;
      touched.push(p);
    }
    const gone = [...before].filter((id) => !this.board.panels[id]);
    gone.forEach((id) => (this.deleted[id] = newRev));
    return { rev: newRev, results, panels: touched, deleted: gone };
  }
  // Another device edits directly.
  remoteEdit(id: string, fields: Partial<Panel>) {
    this.rev++;
    this.board.panels[id] = { ...this.board.panels[id], ...fields, _rev: this.rev };
  }
}

function memoryKV() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
    m,
  };
}

const panel = (id: string, extra: Partial<Panel> = {}): Panel => ({ id, type: 'note', title: id, content: '', ...extra });

function setup(items: Panel[] = [panel('a'), panel('b')]) {
  const server = new FakeServer(items);
  const kv = memoryKV();
  let last: EngineState | null = null;
  const engine = new SyncEngine({ api: server, kv, clientId: 'tab1', onChange: (s) => (last = s), flushDelayMs: 0 });
  return { server, kv, engine, state: () => last! };
}

beforeEach(() => {
  vi.useRealTimers();
});

describe('SyncEngine', () => {
  it('loads a board and shows it', async () => {
    const { engine, state } = setup();
    await engine.open('b', 'u');
    expect(state().local?.order).toEqual(['a', 'b']);
    expect(state().status).toBe('saved');
  });

  it('applies edits immediately and sends them', async () => {
    const { engine, server, state } = setup();
    await engine.open('b', 'u');
    engine.dispatch({ type: 'update_content', panelId: 'a', baseRev: 0, fields: { title: 'Hello' } });
    expect(state().local?.panels.a.title).toBe('Hello');
    expect(state().status).toBe('saving');
    await engine.flush();
    expect(server.board.panels.a.title).toBe('Hello');
    expect(state().status).toBe('saved');
    expect(state().pending).toBe(0);
  });

  it('uses the confirmed panel revision as the base for content edits', async () => {
    const { engine, server } = setup();
    await engine.open('b', 'u');
    server.remoteEdit('a', { title: 'remote' });
    await engine.catchUp();
    const op = engine.dispatch({ type: 'update_content', panelId: 'a', baseRev: 0, fields: { content: 'x' } });
    expect(op && op.type === 'update_content' && op.baseRev).toBe(server.board.panels.a._rev);
  });

  it('folds repeated layout changes into one op', async () => {
    const { engine, server } = setup();
    await engine.open('b', 'u');
    engine.dispatch({ type: 'update_layout', panelId: 'a', layout: { left: 10 } });
    engine.dispatch({ type: 'update_layout', panelId: 'a', layout: { left: 20, top: 5 } });
    await engine.flush();
    expect(server.calls.length).toBe(1);
    expect(server.calls[0].length).toBe(1);
    expect(server.board.panels.a.layoutDesktop).toMatchObject({ left: 20, top: 5 });
  });

  it('never folds into an op that is already being sent', () => {
    const a: Op = { opId: '1', type: 'update_layout', panelId: 'a', layout: { left: 1 } };
    const b: Op = { opId: '2', type: 'update_layout', panelId: 'a', layout: { left: 2 } };
    expect(enqueue([a], b, new Set(['1']))).toHaveLength(2);
    expect(enqueue([a], b, new Set())).toHaveLength(1);
  });

  it('keeps unsent edits in storage and sends them after a reload', async () => {
    const { engine, server, kv } = setup();
    await engine.open('b', 'u');
    server.offline = true;
    engine.dispatch({ type: 'update_content', panelId: 'a', baseRev: 0, fields: { title: 'Offline edit' } });
    await engine.flush();
    expect(kv.getItem(outboxKey('u', 'b'))).toContain('Offline edit');
    engine.close();

    server.offline = false;
    let last: EngineState | null = null;
    const engine2 = new SyncEngine({ api: server, kv, clientId: 'tab1', onChange: (s) => (last = s), flushDelayMs: 0 });
    await engine2.open('b', 'u');
    expect(last!.local?.panels.a.title).toBe('Offline edit');
    await engine2.flush();
    expect(server.board.panels.a.title).toBe('Offline edit');
    expect(kv.getItem(outboxKey('u', 'b'))).toBeNull();
  });

  it('goes offline and retries instead of dropping edits', async () => {
    const { engine, server, state } = setup();
    await engine.open('b', 'u');
    server.offline = true;
    engine.dispatch({ type: 'update_content', panelId: 'a', baseRev: 0, fields: { title: 'x' } });
    await engine.flush();
    expect(state().status).toBe('offline');
    expect(state().pending).toBe(1);
    server.offline = false;
    await engine.flush();
    expect(state().status).toBe('saved');
    expect(server.board.panels.a.title).toBe('x');
  });

  it('replays unsent edits on top of changes from another device', async () => {
    const { engine, server, state } = setup();
    await engine.open('b', 'u');
    server.offline = true;
    engine.dispatch({ type: 'update_content', panelId: 'a', baseRev: 0, fields: { title: 'mine' } });
    await engine.flush();
    server.offline = false;
    server.remoteEdit('b', { title: 'theirs' });
    server.remoteEdit('a', { content: 'their content' });
    // Catch up before our op is sent: the view shows both.
    server.offline = false;
    const sendOps = server.sendOps.bind(server);
    server.sendOps = async () => {
      throw new TypeError('still sending');
    };
    await engine.catchUp();
    expect(state().local?.panels.b.title).toBe('theirs');
    expect(state().local?.panels.a.content).toBe('their content');
    expect(state().local?.panels.a.title).toBe('mine');
    server.sendOps = sendOps;
    await engine.flush();
    expect(server.board.panels.a.title).toBe('mine');
    expect(server.board.panels.a.content).toBe('their content');
  });

  it('an idle tab sends nothing', async () => {
    const { engine, server } = setup();
    await engine.open('b', 'u');
    await engine.catchUp();
    await engine.catchUp();
    expect(server.calls.length).toBe(0);
  });

  it('switching boards keeps and later sends the first board’s edits', async () => {
    const { engine, server, kv } = setup();
    await engine.open('b', 'u');
    server.offline = true;
    engine.dispatch({ type: 'update_content', panelId: 'a', baseRev: 0, fields: { title: 'before switch' } });
    await engine.flush();
    server.offline = false;
    await engine.open('other', 'u');
    // flushOther runs in the background
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(server.board.panels.a.title).toBe('before switch');
    expect(kv.getItem(outboxKey('u', 'b'))).toBeNull();
  });

  it('drops edits the server refuses for good and says so', async () => {
    const { engine, server, state } = setup();
    await engine.open('b', 'u');
    server.sendOps = async () => {
      throw new ApiError(403, 'Board access denied');
    };
    engine.dispatch({ type: 'update_content', panelId: 'a', baseRev: 0, fields: { title: 'x' } });
    await engine.flush();
    expect(state().pending).toBe(0);
    expect(state().notices.some((n) => n.kind === 'error')).toBe(true);
  });

  it('does not let a slow load for an old board overwrite the new one', async () => {
    const { engine, server, state } = setup();
    let release: () => void = () => {};
    const slow = new Promise<void>((r) => (release = r));
    const load = server.loadBoard.bind(server);
    server.loadBoard = async (id, since) => {
      if (id === 'slow') await slow;
      const res = await load(id, since);
      return { ...res, title: id };
    };
    const first = engine.open('slow', 'u');
    await engine.open('fast', 'u');
    release();
    await first;
    expect(state().boardId).toBe('fast');
    expect(state().local?.title).toBe('fast');
  });
});
