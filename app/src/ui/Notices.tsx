import { create } from 'zustand';
import { useEffect } from 'react';
import { useApp, engine } from '../store';

type Toast = { id: number; text: string; action?: { label: string; run: () => void } };
const useToasts = create<{ toasts: Toast[] }>(() => ({ toasts: [] }));
let seq = 0;

export function toast(text: string, action?: Toast['action']) {
  const id = ++seq;
  useToasts.setState((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, action }] }));
  setTimeout(() => dismiss(id), action ? 8000 : 4000);
}

function dismiss(id: number) {
  useToasts.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

export function Notices() {
  const toasts = useToasts((s) => s.toasts);
  const notices = useApp((s) => s.board.notices);
  useEffect(() => {
    const timers = notices.map((n) => setTimeout(() => engine.dismissNotice(n.id), 10000));
    return () => timers.forEach(clearTimeout);
  }, [notices]);
  return (
    <div className="notices" role="status" aria-live="polite">
      {notices.map((n) => (
        <div key={`n${n.id}`} className={`notice notice-${n.kind}`}>
          <span>{n.text}</span>
          <button onClick={() => engine.dismissNotice(n.id)} aria-label="Dismiss">
            ×
          </button>
        </div>
      ))}
      {toasts.map((t) => (
        <div key={t.id} className="notice">
          <span>{t.text}</span>
          {t.action && (
            <button
              className="notice-action"
              onClick={() => {
                t.action!.run();
                dismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button onClick={() => dismiss(t.id)} aria-label="Dismiss">
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
