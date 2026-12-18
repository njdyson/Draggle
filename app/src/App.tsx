import { useEffect, useState } from 'react';
import { checkAuth, initialBoardId, openBoard, refreshBoards, startCatchUpLoop, useApp } from './store';
import { useView } from './view';
import { Login } from './ui/Login';
import { Canvas, fitToWindow } from './ui/Canvas';
import { MobileList } from './ui/Mobile';
import { Toolbar } from './ui/Toolbar';
import { Notices } from './ui/Notices';
import { api } from './api';
import { convertStrays, upgradeOnFirstOpen } from './upgrade';
import { toast } from './ui/Notices';

function useNarrow() {
  const q = '(max-width: 800px)';
  const [narrow, setNarrow] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return narrow;
}

export function App() {
  const { me, authChecked, board } = useApp();
  const narrow = useNarrow();
  const [noBoards, setNoBoards] = useState(false);

  useEffect(() => {
    void checkAuth();
    startCatchUpLoop();
  }, []);

  useEffect(() => {
    if (!me) return;
    (async () => {
      let boards = await refreshBoards().catch(() => []);
      if (!boards.length) {
        const res = await api.createBoard('My board').catch(() => null);
        if (!res) return setNoBoards(true);
        boards = await refreshBoards();
      }
      const upgraded = await upgradeOnFirstOpen(me.userId).catch(() => null);
      if (upgraded && /Upgraded [1-9]/.test(upgraded.message)) toast(`${upgraded.message} Use "Undo upgrade" in a board's menu to put one back.`);
      const id = initialBoardId(boards);
      if (id) await openBoard(id);
    })();
  }, [me]);

  // Load this device's zoom and pan when a board opens; fit it the first time.
  useEffect(() => {
    if (!board.boardId) return;
    const had = localStorage.getItem(`draggle.view.${board.boardId}`);
    useView.getState().loadFor(board.boardId);
    if (!had && board.local) fitToWindow(board.local, window.innerWidth, window.innerHeight - 48);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board.boardId, !!board.local]);

  // Upgraded boards convert anything that arrives in an old shape.
  useEffect(() => {
    convertStrays(board.local, board.boardId, board.access.edit);
  }, [board.local, board.boardId, board.access.edit]);

  const local = board.local;
  const s = local?.settings || {};
  useEffect(() => {
    document.body.dataset.theme = s.theme === 'light' ? 'light' : 'dark';
    const color = s.backgroundColor || '#303030';
    const image = s.backgroundMode !== 'color' && s.background && !narrow ? `url("/Backgrounds/${encodeURIComponent(s.background)}")` : 'none';
    document.body.style.backgroundColor = color;
    document.body.style.backgroundImage = image;
    document.title = local?.title ? `${local.title} · Draggle` : 'Draggle';
  }, [s.theme, s.backgroundColor, s.backgroundMode, s.background, narrow, local?.title]);

  if (!authChecked) return <div className="splash">Loading…</div>;
  if (!me) return <Login />;
  if (noBoards) return <div className="splash">Could not load your boards.</div>;
  if (board.status === 'signedout') return <Login />;
  if (!local) {
    return <div className="splash">{board.status === 'error' || board.status === 'offline' ? `Could not open the board: ${board.error}` : 'Loading board…'}</div>;
  }
  const edit = board.access.edit;
  return (
    <div className={`app ${narrow ? 'narrow' : ''}`}>
      <Toolbar board={local} mobile={narrow} />
      {narrow ? <MobileList board={local} edit={edit} /> : <Canvas board={local} edit={edit} />}
      <Notices />
    </div>
  );
}
