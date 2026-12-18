import type { Op } from '../types';

// Operations wait here, in localStorage, until the server confirms them.
// One queue per user and board, so it survives switching boards, closing
// the tab and losing signal. Cleared on logout.

const PREFIX = 'draggle.outbox.v1.';

export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
  key(i: number): string | null;
  readonly length: number;
}

export function outboxKey(userId: string, boardId: string) {
  return `${PREFIX}${userId}.${boardId}`;
}

export function readOutbox(kv: KV, userId: string, boardId: string): Op[] {
  try {
    const raw = kv.getItem(outboxKey(userId, boardId));
    const ops = raw ? JSON.parse(raw) : [];
    return Array.isArray(ops) ? ops : [];
  } catch {
    return [];
  }
}

export function writeOutbox(kv: KV, userId: string, boardId: string, ops: Op[]) {
  const key = outboxKey(userId, boardId);
  try {
    if (ops.length) kv.setItem(key, JSON.stringify(ops));
    else kv.removeItem(key);
  } catch {
    /* storage full or unavailable: ops stay in memory for this tab */
  }
}

export function boardsWithPendingOps(kv: KV, userId: string): string[] {
  const out: string[] = [];
  const prefix = `${PREFIX}${userId}.`;
  for (let i = 0; i < kv.length; i++) {
    const k = kv.key(i);
    if (k && k.startsWith(prefix)) out.push(k.slice(prefix.length));
  }
  return out;
}

export function clearAllOutboxes(kv: KV) {
  const keys: string[] = [];
  for (let i = 0; i < kv.length; i++) {
    const k = kv.key(i);
    if (k && k.startsWith(PREFIX)) keys.push(k);
  }
  keys.forEach((k) => kv.removeItem(k));
}

// Adds an op, folding it into the last unsent op where that loses nothing:
// repeated layout changes to one panel, or repeated content changes to one
// panel, become a single op. Ops already sent (inFlight) are never changed.
export function enqueue(queue: Op[], op: Op, inFlight: Set<string>): Op[] {
  const last = queue[queue.length - 1];
  if (last && !inFlight.has(last.opId)) {
    if (op.type === 'update_layout' && last.type === 'update_layout' && last.panelId === op.panelId) {
      return [...queue.slice(0, -1), { ...last, layout: { ...last.layout, ...op.layout } }];
    }
    if (op.type === 'update_content' && last.type === 'update_content' && last.panelId === op.panelId) {
      return [...queue.slice(0, -1), { ...last, fields: { ...last.fields, ...op.fields } }];
    }
  }
  return [...queue, op];
}
