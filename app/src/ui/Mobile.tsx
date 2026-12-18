import { useState } from 'react';
import type { BoardData, Panel } from '../types';
import { getLayout } from '../board';
import { bodyFor, PANEL_TYPES, PANEL_TYPES_V2, panelTypesFor, listStyleOf } from '../panels/bodies';
import { docText } from '../format2';
import { takeOffShelf } from './Shelf';
import { toPlain } from '../html';
import { addPanelAt } from './Canvas';
import { isEncrypted } from '../crypto';
import { EncryptedOverlay, usePanelView } from './Encrypted';

// Phones and narrow windows: a list of panels (in reading order), each
// opening full screen. Same data and editors as the canvas.
export function MobileList({ board, edit }: { board: BoardData; edit: boolean }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const ids = board.order.filter((id) => board.panels[id].type !== 'area').sort((a, b) => {
    const la = getLayout(board.panels[a]);
    const lb = getLayout(board.panels[b]);
    return la.top - lb.top || la.left - lb.left;
  });
  const open = openId ? board.panels[openId] : null;
  if (open) return <MobilePanel panel={open} board={board} edit={edit} onBack={() => setOpenId(null)} />;
  return (
    <div className="mobile-list" data-testid="mobile-list">
      {ids.map((id) => {
        const p = board.panels[id];
        return (
          <button key={id} className="mobile-item" style={{ borderLeftColor: p.panelBg || undefined }} onClick={() => setOpenId(id)}>
            <span className="mobile-title">{p.title || 'Untitled'}</span>
            <span className="mobile-meta">{summary(p)}</span>
          </button>
        );
      })}
      {ids.length === 0 && <div className="empty">This board has no panels yet.</div>}
      {edit && (
        <div className="mobile-add">
          {adding ? (
            panelTypesFor(board).filter((t) => t.type !== 'shelf' && t.type !== 'area').map((t) => (
              <button
                key={t.type}
                onClick={() => {
                  const b = ids.length ? getLayout(board.panels[ids[ids.length - 1]]) : { top: 0, height: 0 };
                  setOpenId(addPanelAt(t.type, board, 20, b.top + b.height + 20));
                  setAdding(false);
                }}
              >
                {t.label}
              </button>
            ))
          ) : (
            <button onClick={() => setAdding(true)}>+ New panel</button>
          )}
        </div>
      )}
    </div>
  );
}

function summary(p: Panel): string {
  const type = [...PANEL_TYPES, ...PANEL_TYPES_V2].find((t) => t.type === p.type)?.label || p.type;
  if (isEncrypted(p)) return `${type} · 🔐 encrypted`;
  if (p.todos) {
    const open = p.todos.filter((t) => !t.checked).length;
    return listStyleOf(p) === 'checklist' ? `${type} · ${open} open` : `${type} · ${p.todos.length} items`;
  }
  if (p.type === 'note') return `${type} · ${(p.doc ? docText(p.doc) : toPlain(p.content)).slice(0, 60)}`;
  if (p.type === 'shelf') return `${type} · ${(p.items || []).length} items`;
  return type;
}

function MobilePanel({ panel, board, edit, onBack }: { panel: Panel; board: BoardData; edit: boolean; onBack: () => void }) {
  const pv = usePanelView(panel);
  const view = pv.view;
  const update = pv.update;
  const Body = view ? bodyFor(view) : undefined;
  return (
    <div className="mobile-panel" style={{ backgroundColor: panel.panelBg || undefined }}>
      <div className="mobile-panel-head">
        <button onClick={onBack} aria-label="Back">
          ←
        </button>
        <input
          className="panel-title"
          defaultValue={panel.title || ''}
          key={panel.title || ''}
          readOnly={!edit}
          onBlur={(e) => e.currentTarget.value !== (panel.title || '') && update({ title: e.currentTarget.value })}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
      </div>
      <div className="mobile-panel-body">
        {!view ? (
          <EncryptedOverlay panel={panel} state={pv.state} />
        ) : panel.contentLocked ? (
          <div className="locked">🔒 Content locked. Open it on the canvas view to unlock.</div>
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
          </ul>
        ) : Body ? (
          <Body panel={view} edit={edit} update={update} />
        ) : null}
      </div>
    </div>
  );
}
