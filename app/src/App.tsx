import { useEffect, useState } from 'react';
import { checkAuth, initialBoardId, openBoard, refreshBoards, startCatchUpLoop, useApp } from './store';
import { useView } from './view';
import { Login } from './ui/Login';
import { Canvas, fitToWindow } from './ui/Canvas';
import { MobileList, useMobile } from './ui/Mobile';
import { Toolbar } from './ui/Toolbar';
import { Notices, toast } from './ui/Notices';
import { api } from './api';
import { convertStrays } from './upgrade';
import { AiHost, openAiGenerate, useAiUi } from './ui/AiDialogs';
import { useAi, type WidgetJob } from './ai';
import { watchWidgetJobs } from './widgetJobs';
import { decryptedView, isEncrypted } from './crypto';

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

function announceWidget(job: WidgetJob) {
  const { board, boards } = useApp.getState();
  const what = job.status === 'done' ? 'A widget is ready' : 'A widget build didn’t finish';
  if (job.boardId !== board.boardId) {
    const other = boards.find((b) => b.id === job.boardId);
    if (other) toast(`${what} on “${other.title || 'another board'}”.`, { label: 'Open board', run: () => void openBoard(job.boardId) });
    return;
  }
  if (useAiUi.getState().generateFor === job.panelId) return; // its dialog is open
  const panel = board.local?.panels[job.panelId];
  // An encrypted panel has to be unlocked before its dialog can open.
  const locked = !!panel && isEncrypted(panel) && !decryptedView(panel);
  toast(`${what}${panel?.title ? ` in “${panel.title}”` : ''}.`, panel && !locked ? { label: job.status === 'done' ? 'Review' : 'Details', run: () => openAiGenerate(job.panelId) } : undefined);
}

export function App() {
  const { me, authChecked, board } = useApp();
  const narrow = useNarrow();
  const mobileOpenId = useMobile((s) => s.openId);
  const [noBoards, setNoBoards] = useState(false);

  useEffect(() => {
    void checkAuth();
    startCatchUpLoop();
  }, []);

  useEffect(() => {
    if (!me) return;
    void useAi.getState().load();
    (async () => {
      let boards = await refreshBoards().catch(() => []);
      if (!boards.length) {
        const res = await api.createBoard('My board').catch(() => null);
        if (!res) return setNoBoards(true);
        boards = await refreshBoards();
      }
      const id = initialBoardId(boards);
      if (id) await openBoard(id);
    })();
  }, [me]);

  // Widgets being built on the server: say when one is ready.
  // Waits for the first board, so it knows which board is on screen.
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (board.local) setOpened(true);
  }, [board.local]);
  useEffect(() => (me && opened ? watchWidgetJobs(announceWidget) : undefined), [me, opened]);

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
      {!(narrow && mobileOpenId && local.panels[mobileOpenId]) && <Toolbar board={local} mobile={narrow} />}
      {narrow ? <MobileList board={local} edit={edit} /> : <Canvas board={local} edit={edit} />}
      <AiHost board={local} />
      <Notices />
    </div>
  );
}
