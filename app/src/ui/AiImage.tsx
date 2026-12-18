import { useState } from 'react';
import { aiApi, AiError, ASPECTS, base64ToFile, imageForEditing, modelLabel, useAi, type AiImageReply } from '../ai';
import { prepareImage } from '../upload';
import { uploadFile } from '../api';
import type { BoardData, Panel } from '../types';
import { aiReady, AiErrorLine, openAiSettings, useAiDialogBasics } from './AiDialogs';
import { toast } from './Notices';

// Generate image: describe it (optionally starting from the panel's current
// image), preview, then upload it and put it in the panel.
export function AiImageDialog({ panel, board, update, close }: { panel: Panel; board: BoardData; update: (f: Partial<Panel>) => void; close: () => void }) {
  const { status, load } = useAi();
  const brief = (board.settings.aiBrief || '').trim();
  const [prompt, setPrompt] = useState('');
  const [aspect, setAspect] = useState(() => localStorage.getItem('draggle.aiAspect') || '4:3');
  const [useBrief, setUseBrief] = useState(false);
  const [editCurrent, setEditCurrent] = useState(false);
  const [busy, setBusy] = useState<'making' | 'saving' | null>(null);
  const [error, setError] = useState<{ text: string; needsKey?: boolean } | null>(null);
  const [reply, setReply] = useState<AiImageReply | null>(null);
  useAiDialogBasics(status, load, close, !!busy);
  const current = typeof panel.url === 'string' ? panel.url : '';

  const generate = async () => {
    if (!prompt.trim() || busy) return;
    setBusy('making');
    setError(null);
    setReply(null);
    try {
      localStorage.setItem('draggle.aiAspect', aspect);
      const source = editCurrent && current ? await imageForEditing(current) : undefined;
      setReply(await aiApi.image({ prompt: prompt.trim(), aspect, brief: useBrief ? brief : '', source }));
    } catch (e) {
      setError({ text: e instanceof Error ? e.message : 'Something went wrong', needsKey: e instanceof AiError && e.needsKey });
    } finally {
      setBusy(null);
    }
  };

  const use = async () => {
    if (!reply || busy) return;
    setBusy('saving');
    setError(null);
    try {
      const ext = reply.image.mime.split('/')[1] || 'png';
      const { blob, name } = await prepareImage(base64ToFile(reply.image.data, reply.image.mime, `ai-image.${ext}`));
      const url = await uploadFile(blob, name);
      const before = current;
      update({ url });
      toast('Image added.', { label: 'Undo', run: () => update({ url: before }) });
      close();
    } catch (e) {
      setError({ text: `Could not save the image: ${e instanceof Error ? e.message : ''}` });
      setBusy(null);
    }
  };

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && !busy && close()}>
      <div className="dialog wide ai-generate" role="dialog" aria-label="Generate image" data-testid="ai-image">
        <h2>Generate image</h2>
        {aiReady(status, openAiSettings, 'image') || (
          <>
            <textarea
              autoFocus
              rows={3}
              placeholder={editCurrent ? 'e.g. Make it night time, with lanterns along the harbour' : 'e.g. A storm-battered harbour at dusk, watercolour'}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => (e.ctrlKey || e.metaKey) && e.key === 'Enter' && void generate()}
              aria-label="Describe the image"
              data-testid="ai-prompt"
            />
            <div className="ai-context">
              <label>
                Shape
                <select value={aspect} onChange={(e) => setAspect(e.target.value)} data-testid="ai-aspect">
                  {ASPECTS.map((a) => (
                    <option key={a.value} value={a.value}>
                      {a.label} ({a.value})
                    </option>
                  ))}
                </select>
              </label>
              {current && (
                <label className="check">
                  <input type="checkbox" checked={editCurrent} onChange={(e) => setEditCurrent(e.target.checked)} data-testid="ai-edit-current" /> Start from the current image
                </label>
              )}
              <label className="check" title={brief || 'Set a board brief in Board settings'}>
                <input type="checkbox" checked={useBrief && !!brief} disabled={!brief} onChange={(e) => setUseBrief(e.target.checked)} /> Use the board brief for style and
                setting
              </label>
              <div className="muted small">
                {modelLabel(status, 'image')}{' '}
                <button className="link-button" onClick={openAiSettings}>
                  Change
                </button>
              </div>
            </div>
            {!reply && (
              <div className="row ai-go">
                <button className="primary" disabled={!prompt.trim() || !!busy} onClick={() => void generate()} data-testid="ai-run">
                  {busy === 'making' ? 'Making the image…' : 'Generate'}
                </button>
              </div>
            )}
            {reply && (
              <div className="ai-preview ai-image-preview" data-testid="ai-preview">
                <img src={`data:${reply.image.mime};base64,${reply.image.data}`} alt="Generated image" />
                <div className="muted small">{reply.model}</div>
              </div>
            )}
            {reply && (
              <div className="row ai-apply">
                <button className="primary" onClick={() => void use()} disabled={!!busy} data-testid="ai-use-image">
                  {busy === 'saving' ? 'Saving…' : 'Use image'}
                </button>
                <button onClick={() => void generate()} disabled={!!busy}>
                  {busy === 'making' ? 'Making the image…' : 'Try again'}
                </button>
              </div>
            )}
          </>
        )}
        <AiErrorLine error={error} openSettings={openAiSettings} />
        <div className="dialog-actions">
          <button onClick={close} disabled={!!busy}>
            {reply ? 'Discard' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>
  );
}
