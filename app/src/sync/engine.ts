import { applyOp, fromItems, mergeServerPanels } from '../board';
import type { Access, BoardData, Op, OpInput, OpResult } from '../types';
import { ApiError, type PostResponse, type SyncResponse } from '../api';
import { boardsWithPendingOps, enqueue, readOutbox, writeOutbox, type KV } from './outbox';

// The sync engine owns one open board. The view shows `local`, which is the
// last confirmed server state (`server`) with unsent operations replayed on
// top. Changes come only from dispatch(); nothing watches the page, so an
// idle tab has nothing to send.

export type SyncStatus = 'loading' | 'saved' | 'saving' | 'offline' | 'error' | 'readonly' | 'signedout';

export type Notice = { id: number; kind: 'conflict' | 'deleted' | 'error' | 'info'; text: string };

export type EngineState = {
  boardId: string | null;
  rev: number;
  local: BoardData | null;
  access: Access;
  status: SyncStatus;
  pending: number;
  error: string;
  notices: Notice[];
};

export interface SyncApi {
  loadBoard(id: string, since?: number): Promise<SyncResponse>;
  sendOps(id: string, clientId: string, ops: Op[]): Promise<PostResponse>;
}

type Deps = {
  api: SyncApi;
  kv: KV;
  clientId: string;
  onChange: (s: EngineState) => void;
  flushDelayMs?: number;
};

const BATCH = 100;
const RETRY_DELAYS = [2000, 5000, 10000, 30000];

let opCounter = 0;
export function makeOpId(clientId: string) {
  opCounter++;
  return `${clientId}-${Date.now().toString(36)}-${opCounter.toString(36)}`;
}

export class SyncEngine {
  private deps: Deps;
  private userId = '';
  private boardId: string | null = null;
  private server: BoardData | null = null;
  private rev = 0;
  private access: Access = { edit: false, owner: false };
  private queue: Op[] = [];
  private inFlight = new Set<string>();
  private status: SyncStatus = 'loading';
  private error = '';
  private notices: Notice[] = [];
  private noticeSeq = 0;
  private flushing: Promise<void> | null = null;
  private catching: Promise<void> | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private retry = 0;
  private generation = 0;

  constructor(deps: Deps) {
    this.deps = deps;
  }

  get state(): EngineState {
    const local = this.server ? this.queue.reduce(applyOp, this.server) : null;
    return {
      boardId: this.boardId,
      rev: this.rev,
      local,
      access: this.access,
      status: this.status,
      pending: this.queue.length,
      error: this.error,
      notices: this.notices,
    };
  }

  private emit() {
    this.deps.onChange(this.state);
  }

  private notify(kind: Notice['kind'], text: string) {
    this.notices = [...this.notices.slice(-4), { id: ++this.noticeSeq, kind, text }];
  }

  dismissNotice(id: number) {
    this.notices = this.notices.filter((n) => n.id !== id);
    this.emit();
  }

  async open(boardId: string, userId: string) {
    // Anything unsent for the previous board stays in its queue and is sent
    // in the background; switching boards never drops it.
    const previous = this.boardId;
    if (previous && previous !== boardId && this.queue.length) {
      void this.flushOther(previous);
    }
    this.generation++;
    const gen = this.generation;
    this.clearTimer();
    this.userId = userId;
    this.boardId = boardId;
    this.server = null;
    this.rev = 0;
    this.queue = readOutbox(this.deps.kv, userId, boardId);
    this.inFlight.clear();
    this.flushing = null;
    this.catching = null;
    this.status = 'loading';
    this.error = '';
    this.emit();
    try {
      const res = await this.deps.api.loadBoard(boardId);
      if (gen !== this.generation) return;
      this.applyFull(res);
      this.status = this.access.edit ? (this.queue.length ? 'saving' : 'saved') : 'readonly';
      this.emit();
    } catch (e) {
      if (gen !== this.generation) return;
      this.fail(e);
      this.emit();
      return;
    }
    if (this.queue.length) void this.flush();
    for (const other of boardsWithPendingOps(this.deps.kv, userId)) {
      if (other !== boardId) void this.flushOther(other);
    }
  }

  close() {
    this.generation++;
    this.clearTimer();
    this.boardId = null;
    this.server = null;
    this.queue = [];
  }

  dispatch(input: OpInput): Op | null {
    if (!this.boardId || !this.server || !this.access.edit) return null;
    const op = { ...input, opId: makeOpId(this.deps.clientId) } as Op;
    if (op.type === 'update_content') {
      op.baseRev = this.server.panels[op.panelId]?._rev ?? 0;
    }
    this.queue = enqueue(this.queue, op, this.inFlight);
    this.persist();
    if (this.status === 'saved') this.status = 'saving';
    this.emit();
    this.scheduleFlush(this.deps.flushDelayMs ?? 400);
    return op;
  }

  private persist() {
    if (this.boardId) writeOutbox(this.deps.kv, this.userId, this.boardId, this.queue);
  }

  private clearTimer() {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
  }

  private scheduleFlush(ms: number) {
    this.clearTimer();
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, ms);
  }

  flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    this.flushing = this.doFlush().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async doFlush() {
    const gen = this.generation;
    while (this.boardId && this.queue.length && gen === this.generation) {
      const boardId = this.boardId;
      const batch = this.queue.slice(0, BATCH);
      batch.forEach((op) => this.inFlight.add(op.opId));
      this.status = 'saving';
      this.emit();
      let res: PostResponse;
      try {
        res = await this.deps.api.sendOps(boardId, this.deps.clientId, batch);
      } catch (e) {
        batch.forEach((op) => this.inFlight.delete(op.opId));
        if (gen !== this.generation) return;
        if (e instanceof ApiError && (e.status === 403 || e.status === 400 || e.status === 413)) {
          // The server will never accept these: drop them and reload.
          this.queue = this.queue.filter((op) => !batch.some((b) => b.opId === op.opId));
          this.persist();
          this.notify('error', e.status === 403 ? 'You can no longer edit this board.' : `Some changes could not be saved: ${e.message}`);
          this.emit();
          await this.catchUp(true);
          return;
        }
        this.fail(e);
        this.emit();
        const now = this.status as SyncStatus;
        if (now === 'offline' || now === 'error') {
          const delay = RETRY_DELAYS[Math.min(this.retry, RETRY_DELAYS.length - 1)];
          this.retry++;
          this.scheduleFlush(delay);
        }
        return;
      }
      if (gen !== this.generation) return;
      this.retry = 0;
      const settled = new Set(res.results.map((r) => r.opId));
      batch.forEach((op) => this.inFlight.delete(op.opId));
      this.queue = this.queue.filter((op) => !settled.has(op.opId));
      this.persist();
      this.reportResults(res.results);
      if (this.server) this.server = mergeServerPanels(this.server, res.panels || [], res.deleted || []);
      this.status = this.queue.length ? 'saving' : 'saved';
      this.error = '';
      this.emit();
    }
    if (gen === this.generation && this.boardId) await this.catchUp();
  }

  // Sends another board's leftover queue without opening it.
  private async flushOther(boardId: string) {
    const ops = readOutbox(this.deps.kv, this.userId, boardId);
    if (!ops.length) return;
    try {
      const res = await this.deps.api.sendOps(boardId, this.deps.clientId, ops.slice(0, BATCH));
      const settled = new Set(res.results.map((r) => r.opId));
      const left = readOutbox(this.deps.kv, this.userId, boardId).filter((op) => !settled.has(op.opId));
      writeOutbox(this.deps.kv, this.userId, boardId, left);
      if (left.length) void this.flushOther(boardId);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 403 || e.status === 404 || e.status === 400)) {
        writeOutbox(this.deps.kv, this.userId, boardId, []);
      }
    }
  }

  private reportResults(results: OpResult[]) {
    for (const r of results) {
      if (r.status === 'conflict') {
        this.notify('conflict', 'This panel was also changed on another device. Both versions are kept: look for "(conflicting copy)".');
      } else if (r.status === 'rejected' && r.reason === 'deleted') {
        this.notify('deleted', 'A panel you edited was deleted on another device.');
      } else if (r.status === 'rejected' && r.reason === 'too_large') {
        this.notify('error', 'A panel is too large to save (over 512 KB).');
      }
    }
  }

  catchUp(force = false): Promise<void> {
    if (this.catching) return this.catching;
    this.catching = this.doCatchUp(force).finally(() => {
      this.catching = null;
    });
    return this.catching;
  }

  private async doCatchUp(force: boolean) {
    const gen = this.generation;
    const boardId = this.boardId;
    if (!boardId || !this.server) return;
    try {
      const res = await this.deps.api.loadBoard(boardId, force ? undefined : this.rev);
      if (gen !== this.generation) return;
      if (res.full) {
        this.applyFull(res);
      } else {
        this.server = mergeServerPanels(
          { ...this.server, title: res.title, settings: res.settings || {} },
          res.panels || [],
          res.deleted || [],
        );
        this.rev = res.rev;
        this.access = res.access;
      }
      if (this.status === 'offline' || this.status === 'error') {
        this.status = this.queue.length ? 'saving' : 'saved';
        this.error = '';
      }
      if (!this.access.edit) this.status = 'readonly';
      this.emit();
      if (this.queue.length && !this.flushing && !this.flushTimer && this.access.edit) this.scheduleFlush(200);
    } catch (e) {
      if (gen !== this.generation) return;
      this.fail(e);
      this.emit();
    }
  }

  private applyFull(res: SyncResponse) {
    this.server = fromItems(res.title, res.settings || {}, res.items || []);
    this.rev = res.rev;
    this.access = res.access;
  }

  private fail(e: unknown) {
    if (e instanceof ApiError) {
      if (e.status === 401) {
        this.status = 'signedout';
      } else if (e.status >= 500) {
        this.status = 'error';
      } else {
        this.status = 'error';
      }
      this.error = e.message;
    } else {
      this.status = 'offline';
      this.error = 'No connection';
    }
  }
}
