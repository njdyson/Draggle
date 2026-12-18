import { useEffect, useMemo, useState } from 'react';
import {
  aiApi,
  aiKindOf,
  AiError,
  approxTokens,
  bodyText,
  contentFor,
  contextSources,
  hasKey,
  modelLabel,
  newPanelFor,
  noteHtml,
  previousContent,
  useAi,
  type AiKind,
  type AiProvider,
  type AiReply,
  type ApplyMode,
} from '../ai';
import { isEncrypted } from '../crypto';
import { dispatch } from '../store';
import type { BoardData, Panel } from '../types';
import { toast } from './Notices';
import { create } from 'zustand';
import { usePanelView } from './Encrypted';
import { panelText } from './PanelFrame';

// Which AI dialog is open. Panels and menus open them; AiHost draws them.
export const useAiUi = create<{ generateFor: string | null; settings: boolean }>(() => ({ generateFor: null, settings: false }));
export const openAiGenerate = (panelId: string) => useAiUi.setState({ generateFor: panelId, settings: false });
export const openAiSettings = () => useAiUi.setState({ generateFor: null, settings: true });

export function AiHost({ board }: { board: BoardData }) {
  const { generateFor, settings } = useAiUi();
  const panel = generateFor ? board.panels[generateFor] : null;
  if (settings) return <AiSettingsDialog close={() => useAiUi.setState({ settings: false })} />;
  if (panel) return <AiGenerateHost key={panel.id} panel={panel} board={board} />;
  return null;
}

function AiGenerateHost({ panel, board }: { panel: Panel; board: BoardData }) {
  const pv = usePanelView(panel);
  const view = pv.view;
  const kind = view ? aiKindOf(view) : null;
  if (!view || !kind) return null;
  return (
    <AiGenerateDialog
      panel={view}
      board={board}
      kind={kind}
      update={pv.update}
      panelText={panelText}
      openSettings={openAiSettings}
      close={() => useAiUi.setState({ generateFor: null })}
    />
  );
}

const KEY_HELP: Record<AiProvider, { url: string; where: string }> = {
  google: { url: 'https://aistudio.google.com/apikey', where: 'Google AI Studio' },
  xai: { url: 'https://console.x.ai', where: 'the xAI console' },
};

// Account settings: one API key per provider, and the model used for writing.
export function AiSettingsDialog({ close }: { close: () => void }) {
  const { status, load, set } = useAi();
  const [drafts, setDrafts] = useState<Partial<Record<AiProvider, string>>>({});
  const [busy, setBusy] = useState<AiProvider | 'model' | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  const run = async (what: AiProvider | 'model', job: () => Promise<void>) => {
    setBusy(what);
    setError('');
    try {
      await job();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setBusy(null);
    }
  };

  const providers = (['google', 'xai'] as AiProvider[]).filter((p) => status?.providers[p]);
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog wide ai-settings" role="dialog" aria-label="AI settings">
        <h2>AI settings</h2>
        {!status && <div className="empty">Loading…</div>}
        {status && !status.configured && (
          <p className="muted">AI isn't switched on for this Draggle server yet. It needs an AI secret in the server's config.php.</p>
        )}
        {status?.configured && (
          <>
            <p className="muted">
              Add your own API key for each provider you want to use. Requests are billed to your account with that provider. Keys are stored encrypted on the
              Draggle server and are never shown again.
            </p>
            {providers.map((p) => {
              const info = status.providers[p]!;
              return (
                <div key={p} className="ai-provider" data-testid={`ai-provider-${p}`}>
                  <div className="ai-provider-head">
                    <b>{info.label}</b>
                    <span className={info.set ? 'ai-key-ok' : 'muted'}>{info.set ? `Key saved, ends in ${info.last4}` : 'No key'}</span>
                  </div>
                  <form
                    className="row"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const key = (drafts[p] || '').trim();
                      if (!key) return;
                      void run(p, async () => {
                        set(await aiApi.saveKey(p, key));
                        setDrafts({ ...drafts, [p]: '' });
                        toast(`${info.label} key saved.`);
                      });
                    }}
                  >
                    <input
                      type="password"
                      autoComplete="off"
                      placeholder={info.set ? 'Replace with a new key' : 'Paste API key'}
                      value={drafts[p] || ''}
                      onChange={(e) => setDrafts({ ...drafts, [p]: e.target.value })}
                      aria-label={`${info.label} API key`}
                    />
                    <button type="submit" disabled={busy !== null || !(drafts[p] || '').trim()}>
                      {busy === p ? 'Checking…' : 'Save'}
                    </button>
                    {info.set && (
                      <button
                        type="button"
                        className="danger"
                        disabled={busy !== null}
                        onClick={() => {
                          if (!window.confirm(`Remove your ${info.label} key from Draggle?`)) return;
                          void run(p, async () => set(await aiApi.removeKey(p)));
                        }}
                      >
                        Remove
                      </button>
                    )}
                  </form>
                  <div className="muted small">
                    Get a key from{' '}
                    <a href={KEY_HELP[p].url} target="_blank" rel="noreferrer noopener">
                      {KEY_HELP[p].where}
                    </a>
                    .
                  </div>
                </div>
              );
            })}
            <label>
              Writing model
              <select
                value={status.writing || ''}
                disabled={!hasKey(status) || busy !== null}
                onChange={(e) => {
                  const v = e.target.value;
                  void run('model', async () => set(await aiApi.saveSettings(v)));
                }}
                data-testid="ai-writing-model"
              >
                {!hasKey(status) && <option value="">Add a key first</option>}
                {providers
                  .filter((p) => status.providers[p]?.set)
                  .map((p) => (
                    <optgroup key={p} label={status.providers[p]!.label}>
                      {status.providers[p]!.models.map((m) => (
                        <option key={m.id} value={`${p}:${m.id}`}>
                          {m.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
              </select>
            </label>
            <p className="muted small">
              Used for Write with AI in lists, notes and Q&amp;A. Cheaper “Flash” and “Lite” models are fast and fine for most drafts; larger models write better but
              cost more.
            </p>
          </>
        )}
        {error && <div className="error">{error}</div>}
        <div className="dialog-actions">
          <button onClick={close}>Done</button>
        </div>
      </div>
    </div>
  );
}

const KIND_WORD: Record<AiKind, string> = { list: 'list', note: 'note', qna: 'questions and answers' };
const PLACEHOLDER: Record<AiKind, string> = {
  list: 'e.g. A 4-week beginner running plan based on my goals',
  note: 'e.g. Draft chapter 3: the storm reaches the harbour',
  qna: 'e.g. Questions a new team member would ask about this project',
};

// Write with AI: a prompt, context from the board, a preview, then replace,
// add to the end, or put the result in a new panel.
export function AiGenerateDialog({
  panel,
  board,
  kind,
  update,
  panelText,
  openSettings,
  close,
}: {
  panel: Panel;
  board: BoardData;
  kind: AiKind;
  update: (f: Partial<Panel>) => void;
  panelText: (p: Panel) => string;
  openSettings: () => void;
  close: () => void;
}) {
  const { status, load } = useAi();
  const brief = (board.settings.aiBrief || '').trim();
  const sources = useMemo(() => contextSources(board, panel.id, panelText), [board, panel.id, panelText]);
  const current = useMemo(() => bodyText(panel, panelText), [panel, panelText]);
  const [prompt, setPrompt] = useState('');
  const [picked, setPicked] = useState<Record<string, boolean>>(() => remembered(board, panel.id));
  const [useBrief, setUseBrief] = useState(true);
  // An encrypted panel's own text is only sent if ticked.
  const [useCurrent, setUseCurrent] = useState(!!current && !isEncrypted(panel));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; needsKey?: boolean } | null>(null);
  const [reply, setReply] = useState<AiReply | null>(null);
  const [showPanels, setShowPanels] = useState(false);

  useEffect(() => {
    if (!status) void load();
  }, [status, load]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close, busy]);

  const chosen = sources.filter((s) => picked[s.id] && !s.disabled);
  const chars = prompt.length + (useBrief ? brief.length : 0) + (useCurrent ? current.length : 0) + chosen.reduce((n, s) => n + s.text.length + s.title.length, 0);
  const shelves = sources.filter((s) => s.kind === 'shelf');
  const panels = sources.filter((s) => s.kind === 'panel');
  const pickedPanels = panels.filter((s) => picked[s.id]).length;

  const generate = async () => {
    if (!prompt.trim() || busy) return;
    setBusy(true);
    setError(null);
    setReply(null);
    remember(panel.id, picked);
    try {
      setReply(
        await aiApi.generate({
          kind,
          prompt: prompt.trim(),
          brief: useBrief ? brief : '',
          context: chosen.map((s) => ({ title: s.title, text: s.text })),
          current: useCurrent ? current : '',
        }),
      );
    } catch (e) {
      setError({ text: e instanceof Error ? e.message : 'Something went wrong', needsKey: e instanceof AiError && e.needsKey });
    } finally {
      setBusy(false);
    }
  };

  const apply = (mode: ApplyMode) => {
    if (!reply) return;
    if (mode === 'new') {
      dispatch({ type: 'create_panel', panel: newPanelFor(kind, panel, board, reply.result) });
      toast('Added a new panel beside this one.');
    } else {
      const before = previousContent(kind, panel);
      update(contentFor(kind, panel, reply.result, mode));
      toast(mode === 'replace' ? 'Replaced with the AI draft.' : 'Added the AI draft.', { label: 'Undo', run: () => update(before) });
    }
    close();
  };

  const noKey = status?.configured && !hasKey(status);
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && !busy && close()}>
      <div className="dialog wide ai-generate" role="dialog" aria-label="Write with AI" data-testid="ai-generate">
        <h2>Write with AI</h2>
        {status && !status.configured && <p className="muted">AI isn't switched on for this Draggle server yet.</p>}
        {noKey && (
          <p>
            Add an API key for Google Gemini or xAI Grok first.{' '}
            <button className="link-button" onClick={openSettings}>
              Open AI settings
            </button>
          </p>
        )}
        {status?.configured && !noKey && (
          <>
            <textarea
              autoFocus
              rows={3}
              placeholder={PLACEHOLDER[kind]}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => (e.ctrlKey || e.metaKey) && e.key === 'Enter' && void generate()}
              aria-label={`What should the ${KIND_WORD[kind]} contain?`}
              data-testid="ai-prompt"
            />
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
                About {approxTokens(chars).toLocaleString()} tokens of input · {modelLabel(status)}{' '}
                <button className="link-button" onClick={openSettings}>
                  Change
                </button>
              </div>
            </div>
            {!reply && (
              <div className="row ai-go">
                <button className="primary" disabled={!prompt.trim() || busy} onClick={() => void generate()} data-testid="ai-run">
                  {busy ? 'Writing…' : 'Write'}
                </button>
              </div>
            )}
            {reply && <AiPreview kind={kind} reply={reply} />}
            {reply && (
              <div className="row ai-apply">
                <button className="primary" onClick={() => apply('replace')} data-testid="ai-replace">
                  Replace
                </button>
                <button onClick={() => apply('append')} data-testid="ai-append">
                  Add to end
                </button>
                <button onClick={() => apply('new')} data-testid="ai-new">
                  New panel
                </button>
                <button onClick={() => void generate()} disabled={busy}>
                  {busy ? 'Writing…' : 'Try again'}
                </button>
              </div>
            )}
          </>
        )}
        {error && (
          <div className="error">
            {error.text}{' '}
            {error.needsKey && (
              <button className="link-button" onClick={openSettings}>
                Open AI settings
              </button>
            )}
          </div>
        )}
        <div className="dialog-actions">
          <button onClick={close} disabled={busy}>
            {reply ? 'Discard' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>
  );
}

function AiPreview({ kind, reply }: { kind: AiKind; reply: AiReply }) {
  const r = reply.result;
  return (
    <div className="ai-preview" data-testid="ai-preview">
      {r.title && <div className="ai-preview-title">{r.title}</div>}
      {kind === 'note' && <div className="note-text" dangerouslySetInnerHTML={{ __html: noteHtml(r.html || '') }} />}
      {kind === 'list' && (
        <ul>
          {(r.items || []).map((i, n) => (
            <li key={n}>
              {i.text}
              {i.description && <div className="muted small">{i.description}</div>}
            </li>
          ))}
        </ul>
      )}
      {kind === 'qna' && (
        <dl>
          {(r.items || []).map((i, n) => (
            <div key={n}>
              <dt>{i.question}</dt>
              <dd>{i.answer}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="muted small">
        {reply.usage.input.toLocaleString()} tokens in, {reply.usage.output.toLocaleString()} out · {reply.model}
      </div>
    </div>
  );
}

// The context ticked last time for this panel, per device.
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
