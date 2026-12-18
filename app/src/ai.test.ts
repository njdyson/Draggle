// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { contentFor, contextSources, noteHtml } from './ai';
import { panelText } from './ui/PanelFrame';
import type { BoardData, Panel } from './types';

const board = (panels: Panel[]): BoardData => ({ title: 'B', settings: {}, panels: Object.fromEntries(panels.map((p) => [p.id, p])), order: panels.map((p) => p.id) });

describe('AI context', () => {
  it('sends shelf entries but never encrypted ones, and skips the target panel', () => {
    const target: Panel = { id: 't', type: 'list', style: 'bullets', title: 'Target', todos: [{ id: 'a', text: 'mine' }] };
    const shelf: Panel = {
      id: 's',
      type: 'shelf',
      title: 'Canon',
      items: [
        { kind: 'panel', panel: { item: { id: 'n1', type: 'qna', title: 'World', qa: [{ id: 'q', question: 'Where?', answer: 'An island' }] } } },
        { kind: 'panel', panel: { item: { id: 'n2', type: 'note', title: 'Secret', enc: { v: 1, iv: 'x', ct: 'y' } } as unknown as Panel } },
      ],
    };
    const src = contextSources(board([target, shelf]), 't', panelText);
    expect(src).toHaveLength(1);
    expect(src[0]).toMatchObject({ kind: 'shelf', title: 'Canon', count: 1 });
    expect(src[0].text).toContain('An island');
    expect(src[0].text).not.toContain('Secret');
  });
});

describe('AI results', () => {
  it('keeps only simple formatting in notes', () => {
    const out = noteHtml('<h1>T</h1><p onclick="x()">Hi <a href="javascript:alert(1)">l</a></p><script>bad()</script><img src=x>');
    expect(out).toBe('<h2>T</h2><p>Hi <a>l</a></p>');
  });

  it('appends list items as escaped text', () => {
    const p: Panel = { id: 'l', type: 'list', style: 'checklist', todos: [{ id: 'a', text: 'old' }] };
    const f = contentFor('list', p, { title: '', items: [{ text: '<b>new</b>', description: '' }] }, 'append');
    expect(f.todos?.map((t) => t.text)).toEqual(['old', '&lt;b&gt;new&lt;/b&gt;']);
  });
});
