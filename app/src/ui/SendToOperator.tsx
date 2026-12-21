import { useRef, useState } from 'react';
import type { JSONContent } from '@tiptap/core';
import { htmlToDoc } from '../format2';
import { isEncrypted } from '../crypto';
import { useApp } from '../store';
import type { Panel } from '../types';
import { noteToMarkdown } from './noteMarkdown';
import { toast } from './Notices';
import './SendToOperator.css';

const ORIGIN = 'https://operator.psybob.uk';
const CHANNEL = 'draggle-to-operator/v1';
const MAX_BYTES = 128 * 1024;

type Draft = { doc?: JSONContent; html?: string };

function send(panel: Panel, getDraft: () => Draft, encrypted: boolean, onFinish: () => void): boolean {
  if (encrypted && !window.confirm('Send an unencrypted copy of this note to Operator? Your original will stay encrypted in Draggle.')) return false;

  const draft = getDraft();
  const markdown = noteToMarkdown(draft.doc ?? htmlToDoc(draft.html ?? panel.content));
  const title = (panel.title?.trim() || 'Untitled note').slice(0, 200);
  if (!markdown && !panel.title?.trim()) {
    toast('This note is empty.');
    return false;
  }
  if (new TextEncoder().encode(markdown).length > MAX_BYTES) {
    toast('This note is too large to send to Operator.');
    return false;
  }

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
      popup.postMessage({ channel: CHANNEL, nonce, type: 'note', title, markdown }, ORIGIN);
    } else if (data.type === 'saved' && delivered) {
      finish();
      toast('Note copied to Operator.');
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

export function SendToOperatorButton({ panel, getDraft }: { panel: Panel; getDraft: () => Draft }) {
  const encrypted = useApp((s) => isEncrypted(s.board.local?.panels[panel.id]));
  const busy = useRef(false);
  const [sending, setSending] = useState(false);
  const start = () => {
    if (busy.current) return;
    busy.current = true;
    const started = send(panel, getDraft, encrypted, () => {
      busy.current = false;
      setSending(false);
    });
    if (started) setSending(true);
    else busy.current = false;
  };
  return (
    <button type="button" className="note-send-operator" disabled={sending} onMouseDown={(e) => e.stopPropagation()} onClick={start}>
      {sending ? 'Sending…' : 'Send to Operator'}
    </button>
  );
}
