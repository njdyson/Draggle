import { describe, expect, it } from 'vitest';
import { docText, htmlToTable, isoDate, isV2, upgradePanel } from './format2';
import type { Panel } from './types';

const layout = { left: 10, top: 20, width: 300, height: 200, zIndex: 3 };

describe('upgradePanel', () => {
  it('turns a checklist into a checklist-style list and fixes old dates', () => {
    const p: Panel = {
      id: 'c1',
      type: 'checklist',
      title: 'Jobs',
      panelBg: '',
      layoutDesktop: layout,
      todos: [
        { id: 't1', text: 'Call&nbsp;back', checked: true, description: '', date: '13-06-2026', subtasks: [{ id: 's1', text: 'Sub', checked: false, dueDate: '01-12-2026', description: '' }] },
      ],
    };
    const u = upgradePanel(p);
    expect(u.type).toBe('list');
    expect(u.style).toBe('checklist');
    expect(u.layoutDesktop).toEqual(layout);
    expect(u.todos?.[0]).toMatchObject({ id: 't1', text: 'Call&nbsp;back', checked: true, date: '2026-06-13' });
    expect((u.todos?.[0].subtasks as { date: string }[])[0].date).toBe('2026-12-01');
    expect(isV2(u)).toBe(true);
  });

  it('keeps bullet and numbered lists apart', () => {
    expect(upgradePanel({ id: 'l1', type: 'list', listStyle: 'unordered', todos: [] }).style).toBe('bullets');
    expect(upgradePanel({ id: 'l2', type: 'list', listStyle: 'ordered', todos: [] }).style).toBe('numbers');
    expect(upgradePanel({ id: 'l3', type: 'list', todos: [] }).style).toBe('numbers');
    expect('listStyle' in upgradePanel({ id: 'l4', type: 'list', listStyle: 'ordered', todos: [] })).toBe(false);
  });

  it('turns process steps into list items, escaping their plain text', () => {
    const u = upgradePanel({ id: 'p1', type: 'process', showNumbers: false, steps: [{ id: 'st1', text: 'Fish & chips <b>', description: 'Desc', time: '10:00' }] });
    expect(u).toMatchObject({ type: 'list', style: 'process', showNumbers: false });
    expect(u.todos?.[0]).toMatchObject({ id: 'st1', text: 'Fish &amp; chips &lt;b&gt;', description: 'Desc', time: '10:00' });
    expect('steps' in u).toBe(false);
  });

  it('turns note HTML into an editor document', () => {
    const u = upgradePanel({ id: 'n1', type: 'note', content: '<p>Hello <strong>bold</strong> <a href="https://x.test">link</a></p><ul><li><p>one</p></li></ul><script>bad()</script>' });
    expect(u.content).toBeUndefined();
    expect(u.doc?.type).toBe('doc');
    expect(docText(u.doc)).toBe('Hello bold link one');
    expect(JSON.stringify(u.doc)).toContain('"bold"');
    expect(JSON.stringify(u.doc)).toContain('https://x.test');
    expect(JSON.stringify(u.doc)).not.toContain('bad()');
  });

  it('turns a table with a header row into columns and rows', () => {
    const t = htmlToTable('<tbody><tr><th>Name</th><th>Role</th></tr><tr><td>A</td><td>B&nbsp;</td></tr><tr><td></td><td>C</td></tr></tbody>');
    expect(t.columns.map((c) => c.name)).toEqual(['Name', 'Role']);
    expect(t.rows).toHaveLength(2);
    expect(t.rows[0].cells[t.columns[1].id]).toBe('B');
    expect(t.rows[1].cells[t.columns[0].id]).toBeUndefined();
  });

  it('keeps every row of a table without a header', () => {
    const t = htmlToTable('<tr><td>1</td></tr><tr><td>2</td><td>3</td></tr>');
    expect(t.columns).toHaveLength(2);
    expect(t.columns.every((c) => c.name === '')).toBe(true);
    expect(t.rows).toHaveLength(2);
  });

  it('upgrades what is kept on a shelf, old and new entries alike', () => {
    const shelf = upgradePanel({
      id: 'sh',
      type: 'shelf',
      items: [
        { kind: 'note', title: 'Old note', note: { id: 'on', type: 'note', title: 'Old note', content: '<p>Kept</p>' } },
        { kind: 'process', title: 'Old process', process: { id: 'op', type: 'process', title: 'Old process', steps: [{ id: 'x', text: 'Step' }] } },
        { kind: 'panel', title: 'New', panel: { id: 'np', type: 'checklist', title: 'New', layout, item: { id: 'np', type: 'checklist', title: 'New', todos: [] } } },
      ],
    });
    const items = shelf.items || [];
    expect(items.map((e) => e.kind)).toEqual(['panel', 'panel', 'panel']);
    expect(items.map((e) => e.panel?.item?.type)).toEqual(['note', 'list', 'list']);
    expect(docText(items[0].panel?.item?.doc)).toBe('Kept');
    expect(items[1].panel?.item?.style).toBe('process');
    expect(items[2].panel?.layout).toEqual(layout);
  });

  it('leaves format 2 panels and unchanged types alone', () => {
    const list: Panel = { id: 'x', type: 'list', style: 'bullets', todos: [] };
    expect(upgradePanel(list)).toBe(list);
    const img: Panel = { id: 'i', type: 'image', url: 'https://x.test/a.png' };
    expect(upgradePanel(img)).toBe(img);
  });
});

describe('isoDate', () => {
  it('handles old and new formats', () => {
    expect(isoDate('5-8-2026')).toBe('2026-08-05');
    expect(isoDate('2026-08-05')).toBe('2026-08-05');
    expect(isoDate('')).toBe('');
    expect(isoDate('next week')).toBe('next week');
  });
});
