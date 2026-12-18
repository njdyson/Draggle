import { useMemo, useState, type ReactNode } from 'react';
import { approxTokens, bodyText, contextSources, modelLabel, useAi } from '../ai';
import { isEncrypted } from '../crypto';
import type { BoardData, Panel } from '../types';
import { openAiSettings } from './AiDialogs';

// The context picker shared by the AI dialogs: the board brief, optionally
// this panel's own content, shelves, and other panels on the board. What was
// ticked is remembered per panel on this device.
export function useAiContext(
  board: BoardData,
  panel: Panel,
  panelText: (p: Panel) => string,
  opts: { current?: boolean; shelves?: boolean; briefDefault?: boolean; extraChars?: number; job?: 'writing' | 'image' | 'widget' } = {},
) {
  const status = useAi((s) => s.status);
  const brief = (board.settings.aiBrief || '').trim();
  const wantSources = opts.shelves !== false;
  const sources = useMemo(() => (wantSources ? contextSources(board, panel.id, panelText) : []), [board, panel.id, panelText, wantSources]);
  const current = useMemo(() => (opts.current ? bodyText(panel, panelText) : ''), [panel, panelText, opts.current]);
  const [picked, setPicked] = useState<Record<string, boolean>>(() => remembered(board, panel.id));
  const [useBrief, setUseBrief] = useState(opts.briefDefault !== false);
  // An encrypted panel's own text is only sent if ticked.
  const [useCurrent, setUseCurrent] = useState(!!current && !isEncrypted(panel));
  const [showPanels, setShowPanels] = useState(false);

  const chosen = sources.filter((s) => picked[s.id] && !s.disabled);
  const chars =
    (opts.extraChars || 0) + (useBrief ? brief.length : 0) + (useCurrent ? current.length : 0) + chosen.reduce((n, s) => n + s.text.length + s.title.length, 0);
  const shelves = sources.filter((s) => s.kind === 'shelf');
  const panels = sources.filter((s) => s.kind === 'panel');
  const pickedPanels = panels.filter((s) => picked[s.id]).length;

  const payload = () => {
    remember(panel.id, picked);
    return {
      brief: useBrief ? brief : '',
      context: chosen.map((s) => ({ title: s.title, text: s.text })),
      current: useCurrent ? current : '',
    };
  };

  const ui: ReactNode = (
    <div className="ai-context">
      <div className="menu-label">Context</div>
      <label className="check" title={brief || 'Set a board brief in Board settings'}>
        <input type="checkbox" checked={useBrief && !!brief} disabled={!brief} onChange={(e) => setUseBrief(e.target.checked)} />
        Board brief {brief ? <span className="muted">({brief.length.toLocaleString()} characters)</span> : <span className="muted">(none yet: add one in Board settings)</span>}
      </label>
      {current && (
        <label className="check">
          <input type="checkbox" checked={useCurrent} onChange={(e) => setUseCurrent(e.target.checked)} /> This panel's current content
          {isEncrypted(panel) && <span className="muted">(encrypted)</span>}
        </label>
      )}
      {shelves.map((s) => (
        <label key={s.id} className="check">
          <input type="checkbox" checked={!!picked[s.id] && !s.disabled} disabled={!!s.disabled} onChange={(e) => setPicked({ ...picked, [s.id]: e.target.checked })} />
          Shelf: {s.title} <span className="muted">({s.disabled ? 'empty' : `${s.count} panel${s.count === 1 ? '' : 's'}`})</span>
        </label>
      ))}
      {panels.length > 0 && (
        <button className="link-button" onClick={() => setShowPanels(!showPanels)}>
          {showPanels ? '▾' : '▸'} Other panels on this board{pickedPanels ? ` (${pickedPanels} ticked)` : ''}
        </button>
      )}
      {showPanels && (
        <div className="ai-panel-picks">
          {panels.map((s) => (
            <label key={s.id} className="check" title={s.disabled || undefined}>
              <input type="checkbox" checked={!!picked[s.id] && !s.disabled} disabled={!!s.disabled} onChange={(e) => setPicked({ ...picked, [s.id]: e.target.checked })} />
              {s.title} {s.disabled && <span className="muted">({s.disabled})</span>}
            </label>
          ))}
        </div>
      )}
      <div className="muted small" data-testid="ai-size">
        {opts.job !== 'image' && <>About {approxTokens(chars).toLocaleString()} tokens of input · </>}
        {modelLabel(status, opts.job || 'writing')}{' '}
        <button className="link-button" onClick={openAiSettings}>
          Change
        </button>
      </div>
    </div>
  );
  return { ui, payload, chars };
}

function rememberKey(panelId: string) {
  return `draggle.aiContext.${panelId}`;
}
function remembered(board: BoardData, panelId: string): Record<string, boolean> {
  try {
    const ids = JSON.parse(localStorage.getItem(rememberKey(panelId)) || '[]') as string[];
    return Object.fromEntries(ids.filter((id) => board.panels[id]).map((id) => [id, true]));
  } catch {
    return {};
  }
}
function remember(panelId: string, picked: Record<string, boolean>) {
  try {
    localStorage.setItem(rememberKey(panelId), JSON.stringify(Object.keys(picked).filter((k) => picked[k])));
  } catch {
    /* storage unavailable */
  }
}
