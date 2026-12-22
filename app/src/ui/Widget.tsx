import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { aiApi, AiError, hasKey, useAi, type AiWidgetReply, type WidgetJob } from '../ai';
import { jobFor, markAnnounced, removeWidgetJob, startWidgetJob, useWidgetJobs } from '../widgetJobs';
import type { BodyProps } from '../panels/bodies';
import type { BoardData, Panel } from '../types';
import { useApp } from '../store';
import {
  canLink,
  dataBytes,
  sourcesForAi,
  widgetSources,
  type WidgetSource,
  downloadWidget,
  looksLikeWidget,
  pickHtmlFile,
  readTheme,
  registerWidgetFrame,
  WIDGET_MAX_DATA_BYTES,
  WIDGET_MAX_HTML_BYTES,
  WIDGET_SANDBOX,
  widgetDocument,
  widgetTitle,
  type WidgetTheme,
} from '../widget';
import { aiReady, AiErrorLine, openAiGenerate, openAiSettings, useAiDialogBasics } from './AiDialogs';
import { useAiContext } from './AiContext';
import { panelText } from './PanelFrame';
import { toast } from './Notices';

// Which widget is having its HTML edited by hand. AiHost draws the dialog.
export const useWidgetUi = create<{ codeFor: string | null; linkFor: string | null }>(() => ({ codeFor: null, linkFor: null }));
export const openWidgetCode = (panelId: string) => useWidgetUi.setState({ codeFor: panelId, linkFor: null });

export function linkedIds(p: Panel): string[] {
  return Array.isArray(p.widgetSources) ? p.widgetSources.filter((x): x is string => typeof x === 'string') : [];
}

// Tick the tables and lists on this board that the widget can read.
export function SourcePicker({ board, panel, linked, setLinked }: { board: BoardData; panel: Panel; linked: string[]; setLinked: (ids: string[]) => void }) {
  const options = board.order.map((id) => board.panels[id]).filter((p) => p && p.id !== panel.id && canLink(p));
  const gone = linked.filter((id) => !board.panels[id]);
  return (
    <div className="ai-context widget-sources" data-testid="widget-sources">
      <div className="menu-label">Live data from this board</div>
      {options.length === 0 && <div className="muted small">Add a table or list to this board to feed a widget live data, such as a chart of a table.</div>}
      {options.map((p) => (
        <label key={p.id} className="check">
          <input
            type="checkbox"
            checked={linked.includes(p.id)}
            onChange={(e) => setLinked(e.target.checked ? [...linked, p.id] : linked.filter((x) => x !== p.id))}
          />
          {p.title || 'Untitled'} <span className="muted">({p.type === 'table' ? 'table' : 'list'})</span>
        </label>
      ))}
      {gone.length > 0 && (
        <div className="muted small">
          {gone.length} linked panel{gone.length === 1 ? ' is' : 's are'} no longer on this board.{' '}
          <button className="link-button" onClick={() => setLinked(linked.filter((id) => board.panels[id]))}>
            Unlink
          </button>
        </div>
      )}
      {options.length > 0 && <div className="muted small">The widget can read ticked panels (not change them) and updates when they change.</div>}
    </div>
  );
}

export function WidgetLinkDialog({ board, panel, update, close }: { board: BoardData; panel: Panel; update: (f: Partial<Panel>) => void; close: () => void }) {
  const [linked, setLinked] = useState<string[]>(() => linkedIds(panel));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog" role="dialog" aria-label="Linked data" data-testid="widget-link">
        <h2>Linked data</h2>
        <SourcePicker board={board} panel={panel} linked={linked} setLinked={setLinked} />
        <p className="muted small">
          The widget reads these as <code>draggle.sources</code>. A widget built for different data may need a quick “Change widget with AI” to use them.
        </p>
        <div className="dialog-actions">
          <button onClick={close}>Cancel</button>
          <button
            className="primary"
            onClick={() => {
              update({ widgetSources: linked });
              close();
            }}
            data-testid="widget-link-save"
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

const DEFAULT_TITLES = new Set(['', 'Widget']);

// Fields to write when a widget gets new HTML. The title follows the
// widget's own <title> unless the user has named the panel.
export function widgetFields(panel: Panel, html: string, title?: string): Partial<Panel> {
  const name = (title || widgetTitle(html)).trim();
  return { widgetHtml: html, ...(name && DEFAULT_TITLES.has((panel.title || '').trim()) ? { title: name } : {}) };
}

function useTheme(ref: React.RefObject<HTMLElement | null>): WidgetTheme | null {
  const [theme, setTheme] = useState<WidgetTheme | null>(null);
  useEffect(() => {
    const check = () => {
      const t = readTheme(ref.current);
      setTheme((old) => (old && JSON.stringify(old) === JSON.stringify(t) ? old : t));
    };
    check();
    // Theme and panel colour changes touch these attributes.
    const mo = new MutationObserver(check);
    mo.observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
    const panelEl = ref.current?.closest('.panel, .mobile-panel');
    if (panelEl) mo.observe(panelEl, { attributes: true, attributeFilter: ['style', 'class'] });
    return () => mo.disconnect();
  }, [ref]);
  return theme;
}

// A running widget. The frame is rebuilt only when the HTML changes; data,
// theme and edit access reach it as messages so it never reloads mid-use.
export function WidgetFrame({
  html,
  data,
  edit,
  onSave,
  title,
  sources = [],
}: {
  html: string;
  data: unknown;
  edit: boolean;
  onSave?: (data: unknown) => void;
  title?: string;
  sources?: WidgetSource[];
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const theme = useTheme(wrap);
  const latest = useRef({ data, edit, theme, onSave, sources });
  latest.current = { data, edit, theme, onSave, sources };
  const sourcesJson = JSON.stringify(sources);
  const knownSources = useRef(sourcesJson);
  // The JSON the frame already has, so echoes of its own saves aren't sent back.
  const known = useRef<string>(JSON.stringify(data ?? null));

  const doc = useMemo(
    () => (theme ? widgetDocument(html, { data: latest.current.data ?? null, theme: latest.current.theme!, edit: latest.current.edit, sources: latest.current.sources }) : ''),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [html, !!theme],
  );
  useEffect(() => {
    known.current = JSON.stringify(latest.current.data ?? null);
    knownSources.current = JSON.stringify(latest.current.sources);
  }, [doc]);
  // Linked tables and lists changed: send the new copy.
  useEffect(() => {
    if (sourcesJson === knownSources.current) return;
    knownSources.current = sourcesJson;
    frame.current?.contentWindow?.postMessage({ draggle: 'sources', sources: JSON.parse(sourcesJson) }, '*');
  }, [sourcesJson]);

  useEffect(() => {
    const win = frame.current?.contentWindow;
    if (!win) return;
    return registerWidgetFrame(win, {
      ready: () => undefined,
      save: (next) => {
        const json = JSON.stringify(next ?? null);
        if (json === known.current) return;
        if (!latest.current.edit || !latest.current.onSave) return;
        if (dataBytes(next) > WIDGET_MAX_DATA_BYTES) {
          toast('This widget tried to save more than 200 KB of data, so the change was not saved.');
          return;
        }
        known.current = json;
        latest.current.onSave(next);
      },
    });
  }, [doc]);

  // Changes from elsewhere (another device, Undo) go to the frame.
  useEffect(() => {
    const json = JSON.stringify(data ?? null);
    if (json === known.current) return;
    known.current = json;
    frame.current?.contentWindow?.postMessage({ draggle: 'data', data: data ?? null }, '*');
  }, [data]);
  useEffect(() => {
    if (theme) frame.current?.contentWindow?.postMessage({ draggle: 'theme', theme }, '*');
  }, [theme]);
  useEffect(() => {
    frame.current?.contentWindow?.postMessage({ draggle: 'edit', edit }, '*');
  }, [edit]);

  return (
    <div className="widget-frame" ref={wrap}>
      {doc && <iframe ref={frame} key={doc.length + html.slice(0, 64)} title={title || 'Widget'} sandbox={WIDGET_SANDBOX} srcDoc={doc} referrerPolicy="no-referrer" data-testid="widget-frame" />}
    </div>
  );
}

export function duration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

// Time since a build started, counting on between checks with the server.
function Elapsed({ job }: { job: WidgetJob }) {
  const [now, setNow] = useState(() => Date.now());
  const start = useMemo(() => Date.now() - job.seconds * 1000, [job.seconds]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <>{duration((now - start) / 1000)}</>;
}

// Above the widget: its build is running, ready to look at, or failed.
function WidgetJobBar({ panelId }: { panelId: string }) {
  const job = useWidgetJobs((s) => jobFor(s.jobs, panelId));
  if (!job) return null;
  const open = () => openAiGenerate(panelId);
  return (
    <div className={`widget-job widget-job-${job.status}`} data-testid="widget-job">
      {job.status === 'running' && <span className="widget-spinner" aria-hidden="true" />}
      <span className="widget-job-text">
        {job.status === 'running' ? (
          <>
            Building… <Elapsed job={job} />
          </>
        ) : job.status === 'done' ? (
          'Widget ready to review'
        ) : (
          'The build didn’t finish'
        )}
      </span>
      <button className={job.status === 'done' ? 'primary' : ''} onClick={open} data-testid="widget-job-open">
        {job.status === 'done' ? 'Review' : 'Details'}
      </button>
      {job.status === 'error' && (
        <button onClick={() => void removeWidgetJob(job.id).catch(() => toast('Could not reach Draggle. Check your connection.'))} aria-label="Dismiss">
          Dismiss
        </button>
      )}
    </div>
  );
}

export function WidgetBody(props: BodyProps) {
  const building = useWidgetJobs((s) => !!jobFor(s.jobs, props.panel.id));
  return (
    <div className="widget-body">
      {props.edit && <WidgetJobBar panelId={props.panel.id} />}
      <WidgetContent {...props} building={building && props.edit} />
    </div>
  );
}

function WidgetContent({ panel, edit, update, building }: BodyProps & { building: boolean }) {
  const html = typeof panel.widgetHtml === 'string' ? panel.widgetHtml : '';
  const aiOn = useAi((s) => !!s.status?.configured && hasKey(s.status));
  const board = useApp((s) => s.board.local);
  const sources = useMemo(() => widgetSources(board, panel.widgetSources), [board, panel.widgetSources]);
  // Widgets run code someone wrote, so on boards you can't edit they wait for a click.
  const [run, setRun] = useState(edit);

  if (!html) {
    return (
      <div className="widget-empty" data-testid="widget-empty">
        {!building && <p className="muted">A widget is a small tool that runs in this panel: a calculator, tracker, timer, Kanban board, chart…</p>}
        {building ? null : edit ? (
          <div className="widget-start">
            {aiOn && (
              <button className="primary" onClick={() => openAiGenerate(panel.id)} data-testid="widget-build-ai">
                ✨ Build with AI
              </button>
            )}
            <button onClick={() => openWidgetCode(panel.id)} data-testid="widget-paste">
              Paste HTML
            </button>
            <button
              onClick={async () => {
                const text = await pickHtmlFile();
                if (text === null) return;
                if (!text || !looksLikeWidget(text)) return toast(text ? 'That file doesn’t look like a widget.' : 'That file is too big for a widget (400 KB at most).');
                update(widgetFields(panel, text));
              }}
            >
              Import file
            </button>
            {!aiOn && <span className="muted small">Add an AI key in AI settings to build widgets by describing them.</span>}
          </div>
        ) : (
          <p className="muted">This widget is empty.</p>
        )}
      </div>
    );
  }
  if (!run) {
    return (
      <div className="widget-empty">
        <p className="muted">This widget runs code. It can’t reach the internet or your account.</p>
        <button onClick={() => setRun(true)} data-testid="widget-run">
          Run widget
        </button>
      </div>
    );
  }
  return (
    <WidgetFrame html={html} data={panel.widgetData ?? null} edit={edit} title={panel.title} sources={sources} onSave={(widgetData) => update({ widgetData })} />
  );
}

const EXAMPLES = [
  'A Pomodoro timer with 25/5 minute cycles and a count of sessions today',
  'A Kanban board with To do, Doing and Done columns; drag cards between them',
  'A habit tracker for this week with a streak count',
  'A loan repayment calculator with a chart of the balance over time',
];

// Build or change a widget by describing it.
export function WidgetAiDialog({ panel, board, update, close }: { panel: Panel; board: BoardData; update: (f: Partial<Panel>) => void; close: () => void }) {
  const { status, load } = useAi();
  const current = typeof panel.widgetHtml === 'string' ? panel.widgetHtml : '';
  const [prompt, setPrompt] = useState('');
  const ctx = useAiContext(board, panel, panelText, { current: false, extraChars: prompt.length + current.length, job: 'widget' });
  const boardId = useApp((s) => s.board.boardId);
  const job = useWidgetJobs((s) => jobFor(s.jobs, panel.id));
  const building = job?.status === 'running';
  const [starting, setStarting] = useState(false);
  const busy = starting || building;
  const [error, setError] = useState<{ text: string; needsKey?: boolean } | null>(null);
  const [reply, setReply] = useState<AiWidgetReply | null>(null);
  const [linked, setLinked] = useState<string[]>(() => job?.linked ?? linkedIds(panel));
  const sources = useMemo(() => widgetSources(board, linked), [board, linked]);
  // A build carries on without the dialog, so it can be closed at any time.
  useAiDialogBasics(status, load, close, false);

  // Show what was asked for, also when it was asked on another device.
  const jobId = job?.id;
  useEffect(() => {
    if (!job) return;
    setPrompt((p) => p || job.prompt);
    setLinked(job.linked);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);

  // Fetch the result once the build is done.
  const jobStatus = job?.status;
  useEffect(() => {
    if (!jobId || jobStatus === 'running') return;
    markAnnounced(jobId);
    if (jobStatus === 'error') return;
    let gone = false;
    aiApi
      .widgetResult(jobId)
      .then((r) => !gone && r.result && setReply(r.result))
      .catch((e) => !gone && setError({ text: e instanceof Error ? e.message : 'Something went wrong' }));
    return () => {
      gone = true;
    };
  }, [jobId, jobStatus]);

  const generate = async () => {
    if (!prompt.trim() || busy || !boardId) return;
    setStarting(true);
    setError(null);
    try {
      const { brief, context } = ctx.payload();
      await startWidgetJob({
        boardId,
        panelId: panel.id,
        linked,
        prompt: prompt.trim(),
        brief,
        context,
        sources: sources.length ? sourcesForAi(sources) : undefined,
        ...(current ? { current, data: panel.widgetData ?? null } : {}),
      });
      setReply(null);
    } catch (e) {
      setError({ text: e instanceof Error ? e.message : 'Something went wrong', needsKey: e instanceof AiError && e.needsKey });
    } finally {
      setStarting(false);
    }
  };

  // Stop a build, or throw away its result.
  const remove = async () => {
    if (!job) return;
    try {
      await removeWidgetJob(job.id);
      setReply(null);
      setError(null);
      return true;
    } catch (e) {
      setError({ text: e instanceof Error ? e.message : 'Something went wrong' });
      return false;
    }
  };

  const use = () => {
    if (!reply) return;
    const before: Partial<Panel> = { widgetHtml: current, title: panel.title, widgetSources: linkedIds(panel) };
    update({ ...widgetFields(panel, reply.html, reply.title), widgetSources: linked });
    toast(current ? 'Widget updated.' : 'Widget added.', { label: 'Undo', run: () => update(before) });
    void remove();
    close();
  };

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog wide ai-generate ai-widget" role="dialog" aria-label={current ? 'Change widget' : 'Build a widget'} data-testid="ai-widget">
        <h2>{current ? 'Change widget with AI' : 'Build a widget with AI'}</h2>
        {aiReady(status, openAiSettings) || (
          <>
            <textarea
              autoFocus
              rows={3}
              placeholder={current ? 'e.g. Add a reset button and show totals per week' : `e.g. ${EXAMPLES[0]}`}
              value={prompt}
              readOnly={busy}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => (e.ctrlKey || e.metaKey) && e.key === 'Enter' && void generate()}
              aria-label={current ? 'What should change?' : 'Describe the widget'}
              data-testid="ai-prompt"
            />
            {!current && !prompt && (
              <div className="widget-examples">
                {EXAMPLES.map((x) => (
                  <button key={x} className="chip" onClick={() => setPrompt(x)}>
                    {x}
                  </button>
                ))}
              </div>
            )}
            {!building && (
              <>
                <SourcePicker board={board} panel={panel} linked={linked} setLinked={setLinked} />
                {ctx.ui}
                {current && <p className="muted small">The widget’s saved data is sent too, so its new version can keep using it.</p>}
              </>
            )}
            {building && (
              <div className="widget-building" data-testid="widget-building">
                <span className="widget-spinner" aria-hidden="true" />
                <div>
                  <b>
                    Building… <Elapsed job={job} />
                  </b>
                  <div className="muted small">You can close this, or Draggle itself. The widget will be waiting in this panel when it’s ready.</div>
                </div>
                <button onClick={() => void remove()} data-testid="widget-stop">
                  Stop
                </button>
              </div>
            )}
            {!reply && !building && (
              <div className="row ai-go">
                <button className="primary" disabled={!prompt.trim() || busy || (job?.status === 'done' && !error)} onClick={() => void generate()} data-testid="ai-run">
                  {starting ? 'Starting…' : job?.status === 'done' && !error ? 'Loading the result…' : current ? 'Change' : 'Build'}
                </button>
              </div>
            )}
            {reply && !building && (
              <div className="ai-preview widget-preview" data-testid="ai-preview">
                {reply.title && <div className="ai-preview-title">{reply.title}</div>}
                <WidgetFrame html={reply.html} data={panel.widgetData ?? null} edit={false} title="Preview" sources={sources} />
                <div className="muted small">
                  Preview only: changes here aren’t saved. {reply.usage.input.toLocaleString()} tokens in, {reply.usage.output.toLocaleString()} out
                  {reply.ms ? ` · ${duration(reply.ms / 1000)}` : ''} · {reply.model}
                </div>
              </div>
            )}
            {reply && !building && (
              <div className="row ai-apply">
                <button className="primary" onClick={use} data-testid="ai-use-widget">
                  Use this widget
                </button>
                <button onClick={() => void generate()} disabled={busy}>
                  {starting ? 'Starting…' : 'Try again'}
                </button>
                <button onClick={() => void remove().then((ok) => ok && close())} data-testid="widget-discard">
                  Discard
                </button>
              </div>
            )}
          </>
        )}
        <AiErrorLine error={error || (job?.status === 'error' && !starting ? { text: job.error || 'The build failed. Please try again.' } : null)} openSettings={openAiSettings} />
        <div className="dialog-actions">
          <button onClick={close} data-testid="widget-dialog-close">
            {building ? 'Close and keep building' : reply ? 'Decide later' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>
  );
}

// Paste or edit a widget's HTML by hand.
export function WidgetCodeDialog({ panel, update, close }: { panel: Panel; update: (f: Partial<Panel>) => void; close: () => void }) {
  const current = typeof panel.widgetHtml === 'string' ? panel.widgetHtml : '';
  const [text, setText] = useState(current);
  const [error, setError] = useState('');
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);
  const save = () => {
    const html = text.trim();
    if (html && !looksLikeWidget(html)) return setError('That doesn’t look like a widget. It needs HTML with a script, body or other elements.');
    if (new TextEncoder().encode(html).length > WIDGET_MAX_HTML_BYTES) return setError('That is too big for a widget (400 KB at most).');
    const before: Partial<Panel> = { widgetHtml: current, title: panel.title };
    update(html ? widgetFields(panel, html) : { widgetHtml: '' });
    if (current) toast('Widget saved.', { label: 'Undo', run: () => update(before) });
    close();
  };
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog wide widget-code" role="dialog" aria-label="Widget HTML" data-testid="widget-code">
        <h2>{current ? 'Edit widget HTML' : 'Paste widget HTML'}</h2>
        <p className="muted small">
          One HTML file with inline CSS and JavaScript. It runs sandboxed with no internet access. It can save data with <code>draggle.save(value)</code> and read it
          back from <code>draggle.data</code>.
        </p>
        <textarea className="code" rows={18} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} autoFocus aria-label="Widget HTML" />
        {error && <div className="error">{error}</div>}
        <div className="dialog-actions">
          <button onClick={close}>Cancel</button>
          <button className="primary" onClick={save} data-testid="widget-code-save">
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

export function widgetMenu(panel: Panel, update: (f: Partial<Panel>) => void) {
  const html = typeof panel.widgetHtml === 'string' ? panel.widgetHtml : '';
  return {
    editHtml: () => openWidgetCode(panel.id),
    linkData: () => useWidgetUi.setState({ linkFor: panel.id }),
    exportFile: html ? () => downloadWidget(panel.title || 'widget', html) : null,
    resetData:
      panel.widgetData != null
        ? () => {
            const before = panel.widgetData;
            update({ widgetData: null });
            toast('Widget data cleared.', { label: 'Undo', run: () => update({ widgetData: before }) });
          }
        : null,
  };
}
