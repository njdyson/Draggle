import { create } from 'zustand';

// How this device looks at the board: zoom and pan. Never saved into the
// board, so a laptop and a desktop each keep their own.

type View = {
  boardId: string | null;
  zoom: number;
  panX: number; // board coordinates of the top-left visible point
  panY: number;
  drag: { panelId: string; x: number; y: number } | null; // pointer in board coords while dragging
  editAreas: boolean; // Area panels are locked unless this is on (this device only)
  setEditAreas: (on: boolean) => void;
  setView: (v: Partial<Pick<View, 'zoom' | 'panX' | 'panY'>>) => void;
  setDrag: (d: View['drag']) => void;
  loadFor: (boardId: string) => void;
};

export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 2;
const key = (id: string) => `draggle.view.${id}`;

export const useView = create<View>((set, get) => ({
  boardId: null,
  zoom: 1,
  panX: 0,
  panY: 0,
  drag: null,
  editAreas: false,
  setEditAreas: (editAreas) => set({ editAreas }),
  setView: (v) => {
    const next = { ...v };
    if (next.zoom !== undefined) next.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next.zoom));
    set(next);
    const { boardId, zoom, panX, panY } = get();
    if (boardId) {
      try {
        localStorage.setItem(key(boardId), JSON.stringify({ zoom, panX, panY }));
      } catch {
        /* ignore */
      }
    }
  },
  setDrag: (drag) => set({ drag }),
  loadFor: (boardId) => {
    let saved = { zoom: 1, panX: 0, panY: 0 };
    try {
      const raw = localStorage.getItem(key(boardId));
      if (raw) saved = { ...saved, ...JSON.parse(raw) };
    } catch {
      /* ignore */
    }
    set({ boardId, ...saved, drag: null, editAreas: false });
  },
}));
