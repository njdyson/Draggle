// Upgrading boards to format 2 (see format2.ts), and undoing it.
import { api, ApiError } from './api';
import { stripMeta } from './board';
import { boardFormat, FORMAT, isV2, upgradeFields, upgradePanel } from './format2';
import { dispatch, engine, refreshBoards, useApp } from './store';
import { boardsWithPendingOps } from './sync/outbox';
import type { BoardData, Panel } from './types';

export type UpgradeResult = { ok: boolean; message: string };

function upgradedItems(items: Panel[]): Panel[] {
  return items.map((p) => stripMeta(upgradePanel(p)));
}

async function upgradeById(boardId: string): Promise<'done' | 'skipped'> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await api.loadBoard(boardId);
    if (Number((res.settings as { format?: number } | undefined)?.format) >= FORMAT) return 'skipped';
    if (!res.access?.edit) return 'skipped';
    try {
      await api.upgradeBoard(boardId, res.rev, upgradedItems(res.items || []));
      return 'done';
    } catch (e) {
      // The board changed between reading and upgrading: read it again.
      if (e instanceof ApiError && e.status === 409 && attempt < 2) continue;
      throw e;
    }
  }
  return 'skipped';
}

// Upgrades the open board. Unsent changes are saved first so nothing in
// the local queue is written against the old shapes afterwards.
export async function upgradeCurrentBoard(): Promise<UpgradeResult> {
  const { boardId, local, access } = useApp.getState().board;
  if (!boardId || !local) return { ok: false, message: 'No board is open.' };
  if (!access.edit) return { ok: false, message: 'You can only view this board.' };
  if (boardFormat(local) >= FORMAT) return { ok: false, message: 'This board is already upgraded.' };
  await engine.flush();
  if (useApp.getState().board.pending > 0) return { ok: false, message: 'Some changes are still saving. Try again when the badge says Saved.' };
  try {
    await upgradeById(boardId);
  } finally {
    await engine.catchUp(true);
  }
  return { ok: true, message: 'Board upgraded. "Undo upgrade" in the board menu puts it back.' };
}

// Upgrades every board you own that has no unsent changes.
export async function upgradeAllBoards(): Promise<UpgradeResult> {
  const me = useApp.getState().me;
  await engine.flush();
  const pending = new Set(boardsWithPendingOps(localStorage, me?.userId || ''));
  const boards = (await refreshBoards()).filter((b) => Number(b.is_owner) === 1);
  let done = 0;
  let skipped = 0;
  const failed: string[] = [];
  for (const b of boards) {
    if (pending.has(b.id)) {
      failed.push(`${b.title || 'Untitled'} (has unsaved changes)`);
      continue;
    }
    try {
      (await upgradeById(b.id)) === 'done' ? done++ : skipped++;
    } catch {
      failed.push(b.title || 'Untitled');
    }
  }
  await engine.catchUp(true);
  const parts = [`Upgraded ${done} board${done === 1 ? '' : 's'}`];
  if (skipped) parts.push(`${skipped} already done or skipped`);
  if (failed.length) parts.push(`could not upgrade: ${failed.join(', ')}`);
  return { ok: failed.length === 0, message: `${parts.join('; ')}.` };
}

export async function undoUpgrade(): Promise<UpgradeResult> {
  const { boardId } = useApp.getState().board;
  if (!boardId) return { ok: false, message: 'No board is open.' };
  await engine.flush();
  const snaps = await api.snapshots(boardId);
  const snap = snaps.find((s) => s.reason === 'upgrade');
  if (!snap) return { ok: false, message: 'There is no upgrade to undo on this board.' };
  await api.restoreSnapshot(boardId, snap.id);
  await engine.catchUp(true);
  return { ok: true, message: 'Upgrade undone. Changes made since the upgrade were removed.' };
}

// On an upgraded board, anything that arrives in an old shape (restored
// from the archive, moved from an old board, saved by an older app) is
// converted in place once.
const converted = new Set<string>();
export function convertStrays(board: BoardData | null, boardId: string | null, edit: boolean) {
  if (!board || !boardId || !edit || boardFormat(board) < FORMAT) return;
  for (const id of board.order) {
    const p = board.panels[id];
    const key = `${boardId}:${id}:${p.type}`;
    if (!p || p.type === 'shelf' || isV2(p) || converted.has(key)) continue;
    converted.add(key);
    const fields = upgradeFields(p, upgradePanel(p));
    if (fields) dispatch({ type: 'update_content', panelId: id, baseRev: 0, fields });
  }
}

// The first time someone opens the app after the switch-over, every board
// they own is upgraded (each keeps a snapshot, so "Undo upgrade" works per
// board). Remembered per account on this device.
export async function upgradeOnFirstOpen(userId: string): Promise<UpgradeResult | null> {
  const key = `draggle.upgradedAll.${userId}`;
  if (localStorage.getItem(key)) return null;
  const r = await upgradeAllBoards();
  if (r.ok) localStorage.setItem(key, new Date().toISOString());
  return r;
}
