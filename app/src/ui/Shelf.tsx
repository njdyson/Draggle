import { Icon } from './Icon';
import type { BoardData, Panel, ShelfEntry } from '../types';
import { getLayout, maxZ, shelfEntryId, withLayout } from '../board';
import { forBoard } from '../format2';
import { entryToPanel } from '../legacy';
import { dispatch } from '../store';
import { useView } from '../view';
import { toast } from './Notices';

function entryTitle(e: ShelfEntry): string {
  return e.title || e.panel?.title || e.note?.title || e.process?.title || 'Panel';
}

function entryType(e: ShelfEntry): string {
  const style = e.panel?.item?.style;
  if (typeof style === 'string' && style !== 'bullets' && style !== 'numbers') return style;
  return e.panel?.type || e.panel?.item?.type || (e.note ? 'note' : e.process ? 'process' : '');
}

export function takeOffShelf(shelf: Panel, index: number, board: BoardData) {
  const entry = (shelf.items || [])[index];
  if (!entry) return;
  const raw = entryToPanel(entry);
  const panel = raw ? forBoard(raw, board) : null;
  if (!panel) {
    toast('This shelf item could not be read.');
    return;
  }
  const s = getLayout(shelf);
  const size = getLayout(panel);
  const placed = withLayout(panel, {
    left: s.left + s.width + 10,
    top: s.top,
    width: size.width,
    height: size.height,
    zIndex: maxZ(board) + 1,
  });
  dispatch({
    type: 'move_from_shelf',
    shelfId: shelf.id,
    entryIndex: index,
    entryId: shelfEntryId(entry),
    panel: { ...placed, id: board.panels[placed.id] ? `${placed.id}-${Date.now().toString(36)}` : placed.id },
    layout: getLayout(placed),
  });
}

export function ShelfBody({ panel, board, edit, phone }: { panel: Panel; board: BoardData; edit: boolean; phone?: boolean }) {
  const drag = useView((s) => s.drag);
  const entries = Array.isArray(panel.items) ? panel.items : [];
  const dragging = !!drag && drag.panelId !== panel.id && board.panels[drag.panelId]?.type !== 'shelf';
  return (
    <div className="shelf-body">
      {edit && dragging && (
        <div className="shelf-zone" data-shelf-zone={panel.id}>
          Add to shelf
        </div>
      )}
      {entries.length === 0 && !dragging && (
        <div className="shelf-empty">{phone ? 'This shelf is empty. Open a panel and tap the shelf button at the top to add it here.' : 'Drag a panel onto the “Add to shelf” box to keep it here.'}</div>
      )}
      <ul className="shelf-list">
        {entries.map((e, i) => (
          <li key={`${shelfEntryId(e) || 'e'}-${i}`}>
            <span className="shelf-type">{entryType(e)}</span>
            <span className="shelf-title">{entryTitle(e)}</span>
            {edit && (
              <span className="row-actions always">
                <button title="Put on the board" aria-label="Put on the board" onClick={() => takeOffShelf(panel, i, board)}>
                  <Icon name="boardOut" className="ico" />
                </button>
                <button
                  title="Delete from shelf"
                  aria-label="Delete from shelf"
                  onClick={() => {
                    if (!window.confirm(`Delete "${entryTitle(e)}" from the shelf?`)) return;
                    dispatch({ type: 'update_content', panelId: panel.id, baseRev: 0, fields: { items: entries.filter((_, j) => j !== i) } });
                  }}
                >
                  <Icon name="close" className="ico" />
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
