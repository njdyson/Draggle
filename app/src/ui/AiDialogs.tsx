import { useEffect, useState, type ReactNode } from 'react';
import { useAiContext } from './AiContext';
import { AiImageDialog } from './AiImage';
import { useWidgetUi, WidgetAiDialog, WidgetCodeDialog, WidgetLinkDialog } from './Widget';
import {
  aiApi,
  aiKindOf,
  AiError,
  contentFor,
  hasImageModel,
  hasKey,
  newPanelFor,
  noteHtml,
  previousContent,
  useAi,
  type AiKind,
  type AiProvider,
  type AiReply,
  type AiStatus,
  type ApplyMode,
} from '../ai';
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
  const codeFor = useWidgetUi((s) => s.codeFor);
  const codePanel = codeFor ? board.panels[codeFor] : null;
  const linkFor = useWidgetUi((s) => s.linkFor);
  const linkPanel = linkFor ? board.panels[linkFor] : null;
  if (codePanel) return <WidgetCodeHost key={codePanel.id} panel={codePanel} />;
  if (linkPanel) return <WidgetLinkHost key={linkPanel.id} panel={linkPanel} board={board} />;
  if (settings) return <AiSettingsDialog close={() => useAiUi.setState({ settings: false })} />;
  if (panel) return <AiGenerateHost key={panel.id} panel={panel} board={board} />;
  return null;
}

function AiGenerateHost({ panel, board }: { panel: Panel; board: BoardData }) {
  const pv = usePanelView(panel);
  const view = pv.view;
  if (view?.type === 'widget') return <WidgetAiDialog panel={view} board={board} update={pv.update} close={() => useAiUi.setState({ generateFor: null })} />;
  if (view?.type === 'image') return <AiImageDialog panel={view} board={board} update={pv.update} close={() => useAiUi.setState({ generateFor: null })} />;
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

function WidgetCodeHost({ panel }: { panel: Panel }) {
  const pv = usePanelView(panel);
  if (!pv.view) return null;
  return <WidgetCodeDialog panel={pv.view} update={pv.update} close={() => useWidgetUi.setState({ codeFor: null })} />;
}

function WidgetLinkHost({ panel, board }: { panel: Panel; board: BoardData }) {
  const pv = usePanelView(panel);
  if (!pv.view) return null;
  return <WidgetLinkDialog panel={pv.view} board={board} update={pv.update} close={() => useWidgetUi.setState({ linkFor: null })} />;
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
                  void run('model', async () => set(await aiApi.saveSettings({ writing: v })));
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
              Used for Write with AI in lists, notes and Q&amp;A, and for Continue and Rewrite in notes. Cheaper “Flash” and “Lite” models are fast and fine for most
              drafts; larger models write better but cost more.
            </p>
            <label>
              Image model
              <select
                value={status.image || ''}
                disabled={!hasImageModel(status) || busy !== null}
                onChange={(e) => {
                  const v = e.target.value;
                  void run('model', async () => set(await aiApi.saveSettings({ image: v })));
                }}
                data-testid="ai-image-model"
              >
                {!hasImageModel(status) && <option value="">{hasKey(status) ? 'No image models on your keys' : 'Add a key first'}</option>}
                {providers
                  .filter((p) => status.providers[p]?.set && (status.providers[p]?.imageModels || []).length)
                  .map((p) => (
                    <optgroup key={p} label={status.providers[p]!.label}>
                      {(status.providers[p]!.imageModels || []).map((m) => (
                        <option key={m.id} value={`${p}:${m.id}`}>
                          {m.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
              </select>
            </label>
            <p className="muted small">Used for Generate image in image panels. Each image is billed by the provider, usually a few pence.</p>
            <label>
              Widget model
              <select
                value={status.widget || ''}
                disabled={!hasKey(status) || busy !== null}
                onChange={(e) => {
                  const v = e.target.value;
                  void run('model', async () => set(await aiApi.saveSettings({ widget: v })));
                }}
                data-testid="ai-widget-model"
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
              Used to build and change widgets, which are small programs, so stronger coding models do better here. Builds run in
              the background for up to 15 minutes, so slower models are fine and you can close Draggle while one runs.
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
  const [prompt, setPrompt] = useState('');
  const ctx = useAiContext(board, panel, panelText, { current: true, extraChars: prompt.length });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; needsKey?: boolean } | null>(null);
  const [reply, setReply] = useState<AiReply | null>(null);
  useAiDialogBasics(status, load, close, busy);

  const generate = async () => {
    if (!prompt.trim() || busy) return;
    setBusy(true);
    setError(null);
    setReply(null);
    try {
      setReply(await aiApi.generate({ kind, prompt: prompt.trim(), ...ctx.payload() }));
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

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && !busy && close()}>
      <div className="dialog wide ai-generate" role="dialog" aria-label="Write with AI" data-testid="ai-generate">
        <h2>Write with AI</h2>
        {aiReady(status, openSettings) || (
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
            {ctx.ui}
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
        <AiErrorLine error={error} openSettings={openSettings} />
        <div className="dialog-actions">
          <button onClick={close} disabled={busy}>
            {reply ? 'Discard' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>
  );
}

// Load the AI status if needed, and close on Escape unless busy.
export function useAiDialogBasics(status: AiStatus | null, load: () => Promise<void>, close: () => void, busy: boolean) {
  useEffect(() => {
    if (!status) void load();
  }, [status, load]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close, busy]);
}

// A message in place of the dialog's form when AI can't be used yet; null when it can.
export function aiReady(status: AiStatus | null, openSettings: () => void, job: 'writing' | 'image' = 'writing'): ReactNode | null {
  if (!status) return <div className="empty">Loading…</div>;
  if (!status.configured) return <p className="muted">AI isn't switched on for this Draggle server yet.</p>;
  if (!hasKey(status) || (job === 'image' && !hasImageModel(status)))
    return (
      <p>
        {hasKey(status) ? 'None of your keys can make images yet. Add a Google Gemini or xAI Grok key that can.' : 'Add an API key for Google Gemini or xAI Grok first.'}{' '}
        <button className="link-button" onClick={openSettings}>
          Open AI settings
        </button>
      </p>
    );
  return null;
}

export function AiErrorLine({ error, openSettings }: { error: { text: string; needsKey?: boolean } | null; openSettings: () => void }) {
  if (!error) return null;
  return (
    <div className="error">
      {error.text}{' '}
      {error.needsKey && (
        <button className="link-button" onClick={openSettings}>
          Open AI settings
        </button>
      )}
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
