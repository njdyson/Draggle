// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { listForOperator } from './listForOperator';

describe('the Operator list copy format', () => {
  it('keeps the style, ticks, dates, descriptions, times and subitems', () => {
    expect(
      listForOperator({
        id: 'p', type: 'list', style: 'process', showNumbers: false,
        todos: [{ id: 'a', text: 'Mix &amp; <b>rest</b>', checked: true, date: '2026-12-24', description: 'Gently', time: '10 min',
          subtasks: [{ id: 's', text: 'Weigh', checked: false, date: '2026-12-23', description: '' }, { id: 'blank', text: '' }] }],
      }),
    ).toEqual({
      style: 'process',
      showNumbers: false,
      items: [{ text: 'Mix & rest', checked: true, date: '2026-12-24', description: 'Gently', time: '10 min',
        subtasks: [{ text: 'Weigh', checked: false, date: '2026-12-23', description: '' }] }],
    });
  });

  it('writes out links, and leaves unsafe ones as their words', () => {
    const todos = ['<a href="https://example.org/x">the plan</a>', '<a href="https://example.org/x">example.org/x</a>', '<a href="javascript:alert(1)">click</a>']
      .map((text, i) => ({ id: String(i), text }));
    expect(listForOperator({ id: 'p', type: 'list', style: 'bullets', todos }).items.map((i) => i.text))
      .toEqual(['the plan (https://example.org/x)', 'https://example.org/x', 'click']);
  });

  it('drops blank rows but not what is under one', () => {
    const todos = [{ id: 'a', text: '' }, { id: 'b', text: ' ', subtasks: [{ id: 's', text: 'Kept' }] }];
    expect(listForOperator({ id: 'p', type: 'list', style: 'numbers', todos }).items.map((i) => [i.text, i.subtasks?.length])).toEqual([['Untitled', 1]]);
  });

  it('reads the old checklist, list and process panels', () => {
    expect(listForOperator({ id: 'p', type: 'checklist', todos: [{ id: 'a', text: 'Call', date: '24-12-2026' }] }))
      .toMatchObject({ style: 'checklist', items: [{ text: 'Call', date: '2026-12-24' }] });
    expect(listForOperator({ id: 'p', type: 'list', listStyle: 'unordered', todos: [] }).style).toBe('bullets');
    expect(listForOperator({ id: 'p', type: 'process', steps: [{ id: 'a', text: 'Go', time: '1h' }] }))
      .toMatchObject({ style: 'process', items: [{ text: 'Go', time: '1h' }] });
  });
});
