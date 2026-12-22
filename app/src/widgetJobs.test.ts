import { describe, expect, it } from 'vitest';
import type { WidgetJob } from './ai';
import { jobFor, newlyFinished } from './widgetJobs';

const job = (id: string, panelId: string, status: WidgetJob['status']): WidgetJob => ({ id, boardId: 'b', panelId, status, prompt: '', linked: [], model: 'm', error: null, seconds: 1 });

describe('widget builds', () => {
  const jobs = [job('1', 'p1', 'running'), job('2', 'p2', 'done'), job('3', 'p3', 'error')];
  it('finds the build for a panel', () => {
    expect(jobFor(jobs, 'p2')?.id).toBe('2');
    expect(jobFor(jobs, 'nope')).toBeNull();
  });
  it('announces each finished build once', () => {
    expect(newlyFinished(jobs, new Set()).map((j) => j.id)).toEqual(['2', '3']);
    expect(newlyFinished(jobs, new Set(['2'])).map((j) => j.id)).toEqual(['3']);
  });
});
