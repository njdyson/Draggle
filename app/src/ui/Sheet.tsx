import type { ReactNode } from 'react';
import { create } from 'zustand';

// Which panel is open full screen on a phone. The app hides the board
// toolbar while one is open, so it lives outside the list component.
export const useMobile = create<{ openId: string | null; setOpenId: (id: string | null) => void }>((set) => ({
  openId: null,
  setOpenId: (openId) => set({ openId }),
}));

// True when this panel is showing full screen in the phone layout.
export function useOnPhone(panelId: string) {
  return useMobile((s) => s.openId === panelId);
}

// A sheet that slides up from the bottom, over a dimmed page.
export function Sheet({ title, onClose, children }: { title?: string; onClose: () => void; children: ReactNode }) {
  return (
    <>
      <div className="m-sheet-backdrop" onClick={onClose} />
      <div className="m-sheet" role="dialog" aria-label={title}>
        <div className="m-sheet-handle" />
        {title && <h2>{title}</h2>}
        {children}
      </div>
    </>
  );
}
