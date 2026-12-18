// Every board is on format 2 (see format2.ts). Anything that still arrives
// in an old shape is converted in place.
import { boardFormat, FORMAT, isV2, upgradeFields, upgradePanel } from './format2';
import { dispatch } from './store';
import type { BoardData } from './types';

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
