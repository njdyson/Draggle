import { useEffect, useState } from 'react';
import type { BoardData, Panel } from '../types';
import { dispatch } from '../store';
import { decryptedView, decryptPanelFields, encryptedUpdate, encryptPanelFields, ensureDecrypted, isEncrypted, unlockWith, useCrypt } from '../crypto';
import { toast } from './Notices';
import { Icon } from './Icon';

export type PanelView = {
  view: Panel | null; // null while locked or decrypting
  state: 'plain' | 'open' | 'locked' | 'opening' | 'failed';
  update: (fields: Partial<Panel>) => void;
};

// The panel as the editors see it: decrypted if it is encrypted and the
// passphrase is known, with an update that re-encrypts.
export function usePanelView(panel: Panel): PanelView {
  const passphrase = useCrypt((s) => s.passphrase);
  const entries = useCrypt((s) => s.entries);
  const enc = isEncrypted(panel);
  const ct = enc ? panel.enc.ct : '';
  useEffect(() => {
    if (enc && passphrase) ensureDecrypted(panel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enc, ct, passphrase, panel.id]);
  const send = (fields: Partial<Panel>) => dispatch({ type: 'update_content', panelId: panel.id, baseRev: 0, fields });
  if (!enc) return { view: panel, state: 'plain', update: send };
  const update = (fields: Partial<Panel>) => encryptedUpdate(panel, fields, send);
  if (!passphrase) return { view: null, state: 'locked', update };
  const view = decryptedView(panel, entries);
  if (view) return { view, state: 'open', update };
  const e = entries[panel.id];
  return { view: null, state: e?.failed && e.ct === ct ? 'failed' : 'opening', update };
}

function firstEncrypted(board: BoardData | null | undefined, prefer?: Panel): Panel | null {
  if (prefer && isEncrypted(prefer)) return prefer;
  if (!board) return null;
  for (const id of board.order) if (isEncrypted(board.panels[id])) return board.panels[id];
  return null;
}

// Shown in place of an encrypted panel's content until the passphrase is given.
export function EncryptedOverlay({ panel, state }: { panel: Panel; state: PanelView['state'] }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (state === 'opening') return <div className="locked encrypted">Decrypting…</div>;
  return (
    <form
      className="locked encrypted"
      data-testid="encrypted-overlay"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!pw || !isEncrypted(panel)) return;
        setBusy(true);
        const ok = await unlockWith(pw, panel.enc);
        setBusy(false);
        if (!ok) setErr('Wrong passphrase');
      }}
    >
      <div className="lock-title"><Icon name="lock" className="ico" /> Encrypted</div>
      {state === 'failed' && <div className="error">This panel was encrypted with a different passphrase.</div>}
      <input type="password" placeholder="Passphrase" value={pw} onChange={(e) => (setPw(e.target.value), setErr(''))} autoComplete="off" aria-label="Passphrase" />
      <button type="submit" disabled={busy}>
        {busy ? 'Checking…' : 'Unlock'}
      </button>
      {err && <div className="error">{err}</div>}
    </form>
  );
}

// Asks for the passphrase (twice, the first time) and encrypts the panel.
export function EncryptDialog({ panel, board, close }: { panel: Panel; board: BoardData; close: () => void }) {
  const passphrase = useCrypt((s) => s.passphrase);
  const sample = firstEncrypted(board);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const isNew = !passphrase && !sample;

  const go = async () => {
    setErr('');
    if (!passphrase) {
      if (pw.length < 8) return setErr('Use at least 8 characters.');
      if (isNew && pw !== pw2) return setErr('The two passphrases do not match.');
      setBusy(true);
      const ok = await unlockWith(pw, sample && isEncrypted(sample) ? sample.enc : undefined);
      if (!ok) {
        setBusy(false);
        return setErr('That is not the passphrase your other encrypted panels use.');
      }
    }
    setBusy(true);
    try {
      const fields = await encryptPanelFields(panel);
      dispatch({ type: 'update_content', panelId: panel.id, baseRev: 0, fields });
      toast(`Encrypted "${panel.title || 'panel'}".`);
      close();
    } catch {
      setErr('Could not encrypt this panel.');
      setBusy(false);
    }
  };

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <form
        className="dialog"
        role="dialog"
        aria-label="Encrypt panel"
        onSubmit={(e) => {
          e.preventDefault();
          void go();
        }}
      >
        <h2>Encrypt panel</h2>
        <p>
          The contents of "{panel.title || 'this panel'}" will be encrypted in your browser, so the server only stores scrambled text. The title and position stay
          visible.
        </p>
        {passphrase ? (
          <p>Your passphrase is already unlocked in this tab and will be used.</p>
        ) : isNew ? (
          <>
            <p className="warn">
              <b>If you forget this passphrase the contents cannot be recovered by anyone.</b> One passphrase is used for all your encrypted panels.
            </p>
            <input type="password" autoFocus placeholder="New passphrase" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" aria-label="New passphrase" />
            <input type="password" placeholder="Repeat passphrase" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" aria-label="Repeat passphrase" />
          </>
        ) : (
          <input type="password" autoFocus placeholder="Your passphrase" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="off" aria-label="Passphrase" />
        )}
        {err && <div className="error">{err}</div>}
        <div className="dialog-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" disabled={busy}>
            {busy ? 'Encrypting…' : 'Encrypt'}
          </button>
        </div>
      </form>
    </div>
  );
}

export function removeEncryption(panel: Panel) {
  if (!window.confirm(`Remove encryption from "${panel.title || 'this panel'}"? Its contents will be stored readable on the server again.`)) return;
  const fields = decryptPanelFields(panel);
  if (!fields) return;
  dispatch({ type: 'update_content', panelId: panel.id, baseRev: 0, fields });
  toast('Encryption removed.');
}
