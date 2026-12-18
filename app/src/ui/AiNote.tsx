import { useState } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/core';
import { aiApi, AiError, noteHtml, useAi, type AiReply } from '../ai';
import type { BoardData, Panel } from '../types';
import { useAiContext } from './AiContext';
import { aiReady, AiErrorLine, openAiSettings, useAiDialogBasics } from './AiDialogs';
import { panelText } from './PanelFrame';
import { toast } from './Notices';

const BEFORE_CHARS = 24000; // text before the cursor sent for Continue (the rest is cut)
const AFTER_CHARS = 4000;
const REWRITE_SURROUND = 3000;
const QUICK: string[] = ['Tighter', 'Expand', 'More vivid', 'Simpler', 'Fix spelling and grammar'];

export type NoteRange = { from: number; to: number };

// What the note sends: the selection (Rewrite) or the text around the cursor (Continue).
export function noteAround(editor: Editor, range: NoteRange) {
  const doc = editor.state.doc;
  const size = doc.content.size;
  const from = Math.max(0, Math.min(range.from, size));
  const to = Math.max(from, Math.min(range.to, size));
  const rewrite = to > from;
  const keepBefore = rewrite ? REWRITE_SURROUND : BEFORE_CHARS;
  const keepAfter = rewrite ? REWRITE_SURROUND : AFTER_CHARS;
  const before = doc.textBetween(0, from, '\n\n', ' ');
  const after = doc.textBetween(to, size, '\n\n', ' ');
  return {
    rewrite,
    from,
    to,
    selection: rewrite ? doc.textBetween(from, to, '\n\n', ' ') : '',
    before: before.length > keepBefore ? `…${before.slice(-keepBefore)}` : before,
    after: after.length > keepAfter ? `${after.slice(0, keepAfter)}…` : after,
  };
}

// Continue writing at the cursor, or rewrite the selected text, in a note.
export function NoteAiDialog({ editor, range, panel, board, close }: { editor: Editor; range: NoteRange; panel: Panel; board: BoardData; close: () => void }) {
  const { status, load } = useAi();
  const [around] = useState(() => noteAround(editor, range));
  const mode = around.rewrite ? 'rewrite' : 'continue';
  const [prompt, setPrompt] = useState('');
  const ctx = useAiContext(board, panel, panelText, { extraChars: prompt.length + around.before.length + around.after.length + around.selection.length });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; needsKey?: boolean } | null>(null);
  const [reply, setReply] = useState<AiReply | null>(null);
  useAiDialogBasics(status, load, close, busy);

  const run = async (instruction = prompt) => {
    if (busy || (mode === 'rewrite' && !instruction.trim())) return;
    setBusy(true);
    setError(null);
    setReply(null);
    try {
      const { brief, context } = ctx.payload();
      setReply(
        await aiApi.generate({
          kind: mode,
          prompt: instruction.trim(),
          brief,
          context,
          before: around.before,
          after: around.after,
          selection: around.selection,
        }),
      );
    } catch (e) {
      setError({ text: e instanceof Error ? e.message : 'Something went wrong', needsKey: e instanceof AiError && e.needsKey });
    } finally {
      setBusy(false);
    }
  };

  const accept = () => {
    if (!reply || editor.isDestroyed) return;
    const html = noteHtml(reply.result.html || '');
    const size = editor.state.doc.content.size;
    const from = Math.min(around.from, size);
    const to = Math.min(around.to, size);
    editor.chain().focus().insertContentAt({ from, to }, html).run();
    toast(mode === 'rewrite' ? 'Rewritten.' : 'Added.', { label: 'Undo', run: () => editor.chain().focus().undo().run() });
    close();
  };

  return createPortal(
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && !busy && close()}>
      <div className="dialog wide ai-generate" role="dialog" aria-label={mode === 'rewrite' ? 'Rewrite with AI' : 'Continue with AI'} data-testid="ai-note">
        <h2>{mode === 'rewrite' ? 'Rewrite selection' : 'Continue writing'}</h2>
        {aiReady(status, openAiSettings) || (
          <>
            {mode === 'rewrite' ? (
              <div className="ai-quote" data-testid="ai-selection">
                {around.selection.length > 400 ? `${around.selection.slice(0, 400)}…` : around.selection}
              </div>
            ) : (
              <p className="muted small">AI writes from the cursor, following on from the note so far. Leave the box empty to just carry on.</p>
            )}
            <textarea
              autoFocus
              rows={2}
              placeholder={mode === 'rewrite' ? 'How should it change? e.g. more tension, cut by half' : 'Optional: what happens next, or how much to write'}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => (e.ctrlKey || e.metaKey) && e.key === 'Enter' && void run()}
              aria-label="Instruction"
              data-testid="ai-prompt"
            />
            {mode === 'rewrite' && (
              <div className="ai-chips">
                {QUICK.map((q) => (
                  <button key={q} onClick={() => (setPrompt(q), void run(q))} disabled={busy}>
                    {q}
                  </button>
                ))}
              </div>
            )}
            {ctx.ui}
            {!reply && (
              <div className="row ai-go">
                <button className="primary" disabled={busy || (mode === 'rewrite' && !prompt.trim())} onClick={() => void run()} data-testid="ai-run">
                  {busy ? 'Writing…' : mode === 'rewrite' ? 'Rewrite' : 'Continue'}
                </button>
              </div>
            )}
            {reply && (
              <div className="ai-preview" data-testid="ai-preview">
                <div className="note-text" dangerouslySetInnerHTML={{ __html: noteHtml(reply.result.html || '') }} />
                <div className="muted small">
                  {reply.usage.input.toLocaleString()} tokens in, {reply.usage.output.toLocaleString()} out · {reply.model}
                </div>
              </div>
            )}
            {reply && (
              <div className="row ai-apply">
                <button className="primary" onClick={accept} data-testid="ai-accept">
                  {mode === 'rewrite' ? 'Replace selection' : 'Insert'}
                </button>
                <button onClick={() => void run()} disabled={busy}>
                  {busy ? 'Writing…' : 'Try again'}
                </button>
              </div>
            )}
          </>
        )}
        <AiErrorLine error={error} openSettings={openAiSettings} />
        <div className="dialog-actions">
          <button onClick={close} disabled={busy}>
            {reply ? 'Discard' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
