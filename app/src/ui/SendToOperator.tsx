import { useEffect, useRef, useState } from 'react';
import type { JSONContent } from '@tiptap/core';
import { htmlToDoc } from '../format2';
import { decryptedView, isEncrypted } from '../crypto';
import { useApp } from '../store';
import type { Panel } from '../types';
import { listForOperator, type OperatorList } from './listForOperator';
import { noteToMarkdown } from './noteMarkdown';
import { toast } from './Notices';
import './SendToOperator.css';

const ORIGIN = 'https://operator.psybob.uk';
const CHANNEL = 'draggle-to-operator/v1';
const MAX_BYTES = 128 * 1024;

type Draft = { doc?: JSONContent; html?: string };
export type NoteDraftReader = () => Draft;
const pending = new Set<string>();

type Message = { type: 'note'; title: string; markdown: string } | ({ type: 'list'; title: string } & OperatorList);

export function isListPanel(p: Panel): boolean {
  return p.type === 'list' || p.type === 'checklist' || p.type === 'process';
}

// What to send, or null (and a word on why) when there is nothing to send.
function messageFor(panel: Panel, getDraft: () => Draft): Message | null {
  const name = panel.title?.trim();
  const kind = isListPanel(panel) ? 'list' : 'note';
  const title = (name || `Untitled ${kind}`).slice(0, 200);
  let message: Message;
  let empty: boolean;
  let content: string;
  if (kind === 'list') {
    const list = listForOperator(panel);
    message = { type: 'list', title, ...list };
    empty = !list.items.length;
    content = JSON.stringify(list.items);
  } else {
    const draft = getDraft();
    const markdown = noteToMarkdown(draft.doc ?? (draft.html !== undefined ? htmlToDoc(draft.html) : panel.doc ?? htmlToDoc(panel.content)));
    message = { type: 'note', title, markdown };
    empty = !markdown;
    content = markdown;
  }
  if (empty && !name) {
    toast(`This ${kind} is empty.`);
    return null;
  }
  if (new TextEncoder().encode(content).length > MAX_BYTES) {
    toast(`This ${kind} is too large to send to Operator.`);
    return null;
  }
  return message;
}

// ref names this panel to Operator, so sending it again updates the same note
// or list there instead of adding another.
function send(panel: Panel, ref: string, getDraft: () => Draft, encrypted: boolean, onFinish: () => void): boolean {
  const what = isListPanel(panel) ? 'list' : 'note';
  if (encrypted && !window.confirm(`Send an unencrypted copy of this ${what} to Operator? Your original will stay encrypted in Draggle.`)) return false;

  const message = messageFor(panel, getDraft);
  if (!message) return false;

  const nonce = crypto.randomUUID();
  const popup = window.open(ORIGIN + '/import/draggle#' + nonce, '_blank');
  if (!popup) {
    toast('Allow pop-ups for Draggle to open Operator.');
    return false;
  }

  let delivered = false;
  const receive = (event: MessageEvent) => {
    if (event.origin !== ORIGIN || event.source !== popup) return;
    const data = event.data;
    if (data?.channel !== CHANNEL || data?.nonce !== nonce) return;
    if (data.type === 'ready' && !delivered) {
      delivered = true;
      popup.postMessage({ ...message, channel: CHANNEL, nonce, ref }, ORIGIN);
    } else if (data.type === 'saved' && delivered) {
      finish();
      toast(`${what === 'list' ? 'List' : 'Note'} copied to Operator.`);
    } else if (data.type === 'updated' && delivered) {
      finish();
      if (data.kept === true) toast('List updated in Operator. The version you had changed there is in its Recently deleted.');
      else toast(`${what === 'list' ? 'List' : 'Note'} updated in Operator.`);
    } else if (data.type === 'failed' && delivered) {
      finish();
      toast('Operator couldn’t confirm the copy. Check Operator before trying again.');
    }
  };

  function finish() {
    window.removeEventListener('message', receive);
    window.clearInterval(closed);
    window.clearTimeout(deadline);
    onFinish();
  }

  window.addEventListener('message', receive);
  const closed = window.setInterval(() => {
    if (popup.closed) {
      finish();
      if (delivered) toast('Operator closed before confirming the copy.');
    }
  }, 1000);
  const deadline = window.setTimeout(() => {
    finish();
    toast(delivered ? 'Operator didn’t confirm the copy. Check Operator before trying again.' : 'Operator didn’t connect. Sign in there and try again.');
  }, 5 * 60 * 1000);
  return true;
}

type ActionProps = { panel: Panel; getDraft?: NoteDraftReader; close: () => void };

export function SendToOperatorItem({ panel, getDraft, close }: ActionProps) {
  const boardId = useApp((s) => s.board.boardId);
  const key = JSON.stringify([boardId, panel.id]);
  const start = () => {
    if (pending.has(key)) return;
    // Commit anything still being typed in a list, then read the list as it is now.
    if (isListPanel(panel)) (document.activeElement as HTMLElement | null)?.blur?.();
    const board = useApp.getState().board;
    const raw = board.local?.panels[panel.id];
    if (board.boardId !== boardId || !raw) return;
    const started = send(isListPanel(panel) ? decryptedView(raw) ?? panel : panel, `${boardId}/${panel.id}`, getDraft ?? (() => ({})), isEncrypted(raw), () => pending.delete(key));
    if (started) pending.add(key);
    close();
  };
  const sending = pending.has(key);
  return (
    <button type="button" disabled={sending} onClick={start}>
      {sending ? 'Sending…' : 'Send to Operator'}
    </button>
  );
}

// The regular board has a panel menu already. Focus and phone views use
// their own header, so expose the same action in a small overflow menu there.
export function OperatorMenu({ panel, getDraft }: Omit<ActionProps, 'close'>) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', dismiss, true);
    return () => window.removeEventListener('pointerdown', dismiss, true);
  }, [open]);
  return (
    <div className="note-panel-menu-anchor" ref={ref}>
      <button type="button" className="panel-menu-button" aria-label="Panel menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        ⋯
      </button>
      {open && <div className="panel-menu menu"><SendToOperatorItem panel={panel} getDraft={getDraft} close={() => setOpen(false)} /></div>}
    </div>
  );
}
