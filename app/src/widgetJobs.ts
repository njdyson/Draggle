// Widget builds that run on the server. A build carries on when the app is
// closed; this keeps track of the user's builds, says when one is ready, and
// is checked again whenever the app is opened or comes back into view.
import { create } from 'zustand';
import { aiApi, useAi, type WidgetJob } from './ai';

export const useWidgetJobs = create<{ jobs: WidgetJob[] }>(() => ({ jobs: [] }));

type Ready = (job: WidgetJob) => void;
let onFinished: Ready = () => undefined;
let announced = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;
let wanted = false; // signed in, with AI switched on
let latest = 0; // so a slow answer never overwrites a newer one

const POLL_MS = 4000;

export function jobFor(jobs: WidgetJob[], panelId: string): WidgetJob | null {
  return jobs.find((j) => j.panelId === panelId) || null;
}

// Finished builds not yet announced on this visit.
export function newlyFinished(jobs: WidgetJob[], seen: Set<string>): WidgetJob[] {
  return jobs.filter((j) => j.status !== 'running' && !seen.has(j.id));
}

function schedule() {
  clearTimeout(timer);
  if (wanted && document.visibilityState === 'visible' && useWidgetJobs.getState().jobs.some((j) => j.status === 'running')) {
    timer = setTimeout(() => void refreshWidgetJobs(), POLL_MS);
  }
}

export async function refreshWidgetJobs() {
  if (!wanted) return;
  const mine = ++latest;
  try {
    const { jobs } = await aiApi.widgetJobs();
    if (mine !== latest || !wanted) return;
    useWidgetJobs.setState({ jobs });
    for (const j of newlyFinished(jobs, announced)) {
      announced.add(j.id);
      onFinished(j);
    }
  } catch {
    /* offline or a server hiccup: try again on the next tick */
  }
  if (mine === latest) schedule();
}

export async function startWidgetJob(req: Parameters<typeof aiApi.widgetStart>[0]) {
  const { job } = await aiApi.widgetStart(req);
  latest++;
  useWidgetJobs.setState((s) => ({ jobs: [job, ...s.jobs.filter((j) => j.panelId !== job.panelId)] }));
  schedule();
}

// Stop a running build, or clear a finished one.
export async function removeWidgetJob(id: string) {
  await aiApi.widgetRemove(id);
  latest++;
  useWidgetJobs.setState((s) => ({ jobs: s.jobs.filter((j) => j.id !== id) }));
  schedule();
}

// The dialog is showing this result already, so it needs no message.
export function markAnnounced(id: string) {
  announced.add(id);
}

export function watchWidgetJobs(finished: Ready): () => void {
  onFinished = finished;
  announced = new Set();
  const check = () => {
    wanted = !!useAi.getState().status?.configured;
    if (wanted && document.visibilityState === 'visible') void refreshWidgetJobs();
  };
  const unsubscribe = useAi.subscribe((s, old) => !!s.status?.configured !== !!old.status?.configured && check());
  check();
  window.addEventListener('focus', check);
  window.addEventListener('online', check);
  document.addEventListener('visibilitychange', check);
  return () => {
    wanted = false;
    latest++;
    clearTimeout(timer);
    unsubscribe();
    window.removeEventListener('focus', check);
    window.removeEventListener('online', check);
    document.removeEventListener('visibilitychange', check);
    useWidgetJobs.setState({ jobs: [] });
  };
}
