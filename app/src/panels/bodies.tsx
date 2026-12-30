import { imageFromTransfer, pickImage, uploadImage } from '../upload';
import type { JSX } from 'react';
import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type RefObject } from 'react';
import { useAi } from '../ai';
import { openAiGenerate } from '../ui/AiDialogs';
import type { BoardData, LinkItem, Panel, QA, Step, Subtask, Todo } from '../types';
import VideoBody from './VideoBody';
import { WidgetBody } from '../ui/Widget';
import { Editable } from '../ui/Editable';
import { clean, escapeText, safeUrl } from '../html';
import { boardFormat, FORMAT, isoDate, type ListStyle } from '../format2';
import NoteDocBody from './NoteDoc';
import type { NoteDraftReader } from '../ui/SendToOperator';
import TableGridBody from './TableGrid';
import { nestTodo, newId } from '../board';
import { dispatch, useApp } from '../store';
import { isEncrypted } from '../crypto';
import { toast } from '../ui/Notices';
import { Icon } from '../ui/Icon';
import { Sheet, useOnPhone } from '../ui/Sheet';

export type BodyProps = {
  panel: Panel;
  edit: boolean;
  update: (fields: Partial<Panel>) => void;
  noteDraft?: RefObject<NoteDraftReader | null>;
};

const TODO_MIME = 'application/x-draggle-todo';
// Holding a dragged item over another one this long offers to make it a subitem.
const NEST_HOLD_MS = 700;
// The item being dragged: its id cannot be read from the drag until the drop.
let draggedTodo: string | null = null;

function isOverdue(date: string | undefined) {
  if (!date) return false;
  const d = new Date(`${isoDate(date)}T00:00:00`);
  if (isNaN(d.getTime())) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return d < today;
}

// Checklist, List and (in format 2) every List style share one body.
export function listStyleOf(p: Panel): ListStyle {
  if (typeof p.style === 'string') return p.style as ListStyle;
  if (p.type === 'checklist') return 'checklist';
  return p.listStyle === 'unordered' ? 'bullets' : 'numbers';
}

// Old boards store dates as DD-MM-YYYY; format 2 stores YYYY-MM-DD.
function storeDate(iso: string, v2: boolean) {
  if (!iso || v2) return iso;
  const [y, m, d] = iso.split('-');
  return `${d}-${m}-${y}`;
}

function showDate(value: string | undefined) {
  const iso = isoDate(value);
  const d = new Date(`${iso}T00:00:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || isNaN(d.getTime())) return value || '';
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}

function DueDate({ value, done, edit, onChange, startOpen, onClose }: { value: string | undefined; done?: boolean; edit: boolean; onChange: (iso: string) => void; startOpen?: boolean; onClose?: () => void }) {
  const [open, setOpenState] = useState(!!startOpen);
  const setOpen = (v: boolean) => {
    setOpenState(v);
    if (!v) onClose?.();
  };
  if (open && edit) {
    return (
      <input
        type="date"
        className="date-input"
        autoFocus
        defaultValue={isoDate(value)}
        onChange={(e) => e.target.value && onChange(e.target.value)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === 'Escape') && setOpen(false)}
      />
    );
  }
  if (!value) return null;
  return (
    <span className={`due ${isOverdue(value) && !done ? 'overdue' : ''}`} title={edit ? 'Change date' : undefined} onClick={() => edit && setOpen(true)}>
      {showDate(value)}
      {edit && (
        <button
          className="due-clear"
          title="Remove date"
          onClick={(e) => {
            e.stopPropagation();
            onChange('');
          }}
        >
          <Icon name="close" className="ico" />
        </button>
      )}
    </span>
  );
}

export function ListBody({ panel, edit, update }: BodyProps) {
  const v2 = typeof panel.style === 'string';
  const style = listStyleOf(panel);
  const checks = style === 'checklist';
  const process = style === 'process';
  const ordered = style === 'numbers';
  const numbered = process && panel.showNumbers !== false;
  const todos: Todo[] = Array.isArray(panel.todos) ? panel.todos : [];
  const [draft, setDraft] = useState('');
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [nestInto, setNestInto] = useState<string | null>(null);
  // The item the drag is over, and whether it has been held there long enough.
  const hold = useRef<{ id: string; timer: ReturnType<typeof setTimeout>; ready: boolean; onEdge: boolean } | null>(null);
  const [dateFor, setDateFor] = useState<string | null>(null);

  const setTodos = (next: Todo[]) => update({ todos: next });
  const patch = (id: string, fields: Partial<Todo>) => setTodos(todos.map((t) => (t.id === id ? { ...t, ...fields } : t)));
  const subs = (t: Todo): Subtask[] => (Array.isArray(t.subtasks) ? t.subtasks : []);
  const patchSub = (t: Todo, sid: string, fields: Partial<Subtask>) =>
    patch(t.id, { subtasks: subs(t).map((s) => (s.id === sid ? { ...s, ...fields } : s)) });
  const subDate = (s: Subtask) => (v2 ? s.date : s.dueDate || s.date);

  const endHover = () => {
    if (hold.current) clearTimeout(hold.current.timer);
    hold.current = null;
    setDropAt(null);
    setNestInto(null);
  };
  useEffect(() => {
    // A cancelled drag ends on the list it came from, not on this one.
    document.addEventListener('dragend', endHover);
    return () => {
      document.removeEventListener('dragend', endHover);
      if (hold.current) clearTimeout(hold.current.timer);
    };
  }, []);

  const overItem = (e: DragEvent<HTMLLIElement>, t: Todo, index: number) => {
    if (!e.dataTransfer.types.includes(TODO_MIME)) return;
    e.preventDefault();
    // The top edge of a row always means "put it before this one", so there
    // is no hurry when reordering. Process steps have no subitems.
    const row = e.currentTarget.querySelector('.todo-row')!.getBoundingClientRect();
    const onEdge = e.clientY < row.top + row.height * 0.3;
    if (hold.current?.id !== t.id) {
      if (hold.current) clearTimeout(hold.current.timer);
      const h = {
        id: t.id,
        ready: false,
        onEdge,
        timer: setTimeout(() => {
          h.ready = true;
          if (!h.onEdge) setNestInto(t.id);
        }, NEST_HOLD_MS),
      };
      hold.current = h;
      if (process || draggedTodo === t.id) clearTimeout(h.timer);
    }
    hold.current.onEdge = onEdge;
    setDropAt(index);
    setNestInto(hold.current.ready && !onEdge ? t.id : null);
  };

  const leaveItem = (e: DragEvent<HTMLLIElement>) => {
    // Moving between the parts of one item also fires this.
    const to = e.relatedTarget as Node | null;
    const r = e.currentTarget.getBoundingClientRect();
    const inside = to ? e.currentTarget.contains(to) : e.clientX > r.left && e.clientX < r.right && e.clientY > r.top && e.clientY < r.bottom;
    if (!inside) endHover();
  };

  const add = () => {
    const text = draft.trim();
    if (!text) return;
    setTodos([...todos, { id: newId(process ? 'step' : 'todo'), text: escapeText(text), checked: false, date: '', description: '', ...(v2 ? { time: '' } : {}), subtasks: [] }]);
    setDraft('');
  };

  const onDrop = (e: DragEvent, index: number, into?: string | null) => {
    const raw = e.dataTransfer.getData(TODO_MIME);
    endHover();
    if (!raw) return;
    e.preventDefault();
    const { panelId, itemId } = JSON.parse(raw) as { panelId: string; itemId: string };
    // Items cannot move between an encrypted panel and another panel.
    if (panelId !== panel.id) {
      const panels = useApp.getState().board.local?.panels;
      if (isEncrypted(panels?.[panelId]) || isEncrypted(panels?.[panel.id])) {
        e.preventDefault();
        toast('Items cannot be moved into or out of an encrypted panel.');
        return;
      }
    }
    if (panelId === panel.id) {
      const from = todos.findIndex((t) => t.id === itemId);
      if (from < 0) return;
      const next = [...todos];
      const [moved] = next.splice(from, 1);
      if (into) {
        const nested = nestTodo(next, moved, into);
        if (nested) setTodos(nested);
        return;
      }
      next.splice(from < index ? index - 1 : index, 0, moved);
      setTodos(next);
    } else {
      dispatch({ type: 'move_item', fromPanelId: panelId, toPanelId: panel.id, itemId, ...(into ? { intoItemId: into } : { toIndex: index }) });
    }
  };

  const ListTag = ordered || process ? 'ol' : 'ul';
  return (
    <div className="list-body">
      <ListTag className={`todo-list ${ordered ? 'ordered' : ''} ${checks ? 'checks' : ''} ${process ? 'process' : ''}`}>
        {todos.map((t, i) => (
          <li
            key={t.id}
            className={`todo ${t.checked && checks ? 'done' : ''} ${nestInto === t.id ? 'nest-into' : dropAt === i ? 'drop-before' : ''}`}
            draggable={edit}
            onDragStart={(e) => {
              if ((e.target as HTMLElement).closest('.editable, input')) return;
              e.dataTransfer.setData(TODO_MIME, JSON.stringify({ panelId: panel.id, itemId: t.id }));
              draggedTodo = t.id;
              e.stopPropagation();
            }}
            onDragOver={(e) => overItem(e, t, i)}
            onDragLeave={leaveItem}
            onDrop={(e) => onDrop(e, i, nestInto === t.id ? t.id : null)}
          >
            <div className="todo-row">
              {checks && <input type="checkbox" checked={!!t.checked} disabled={!edit} onChange={(e) => patch(t.id, { checked: e.target.checked })} />}
              {numbered && <span className="step-no">{i + 1}</span>}
              <span className="todo-main">
                <Editable as="span" value={t.text} disabled={!edit} singleLine placeholder={process ? 'Step' : undefined} className="todo-text" onCommit={(v) => patch(t.id, { text: v })} />
                <DueDate
                  key={dateFor === t.id ? 'open' : 'shut'}
                  value={t.date}
                  done={t.checked}
                  edit={edit}
                  startOpen={dateFor === t.id}
                  onClose={() => setDateFor(null)}
                  onChange={(iso) => patch(t.id, { date: storeDate(iso, v2) })}
                />
              </span>
              {process && <Editable as="span" plain singleLine value={t.time} disabled={!edit} placeholder="Time" className="step-time" onCommit={(v) => patch(t.id, { time: v })} />}
              {edit && (
                <span className="row-actions">
                  {!process && (
                    <button title="Add subitem" onClick={() => patch(t.id, { subtasks: [...subs(t), { id: newId('subtask'), text: '', checked: false, ...(v2 ? { date: '' } : { dueDate: '' }) }] })}>
                      <Icon name="plus" className="ico" />
                    </button>
                  )}
                  {!t.date && (
                    <button title="Add a date" onClick={() => setDateFor(t.id)}>
                      <Icon name="calendar" className="ico" />
                    </button>
                  )}
                  <button title="Delete" onClick={() => setTodos(todos.filter((x) => x.id !== t.id))}>
                    <Icon name="close" className="ico" />
                  </button>
                </span>
              )}
            </div>
            {(process || t.description) && (
              <Editable plain value={t.description} disabled={!edit} placeholder="Description" className="step-desc" onCommit={(v) => patch(t.id, { description: v })} />
            )}
            {subs(t).length > 0 && (
              <ul className="subtasks">
                {subs(t).map((s) => (
                  <li key={s.id} className={s.checked && checks ? 'done' : ''}>
                    {checks && <input type="checkbox" checked={!!s.checked} disabled={!edit} onChange={(e) => patchSub(t, s.id, { checked: e.target.checked })} />}
                    <span className="todo-main">
                      <Editable as="span" value={s.text} disabled={!edit} singleLine placeholder="Subitem" className="todo-text" onCommit={(v) => patchSub(t, s.id, { text: v })} />
                      <DueDate value={subDate(s)} done={s.checked} edit={edit} onChange={(iso) => patchSub(t, s.id, v2 ? { date: iso } : { dueDate: storeDate(iso, false), date: '' })} />
                      {s.description && <span className="sub-desc">{s.description}</span>}
                    </span>
                    {edit && (
                      <span className="row-actions">
                        <button title="Delete subitem" onClick={() => patch(t.id, { subtasks: subs(t).filter((x) => x.id !== s.id) })}>
                          <Icon name="close" className="ico" />
                        </button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
        {edit && (
          <li
            className={`todo-drop-end ${dropAt === todos.length ? 'drop-before' : ''}`}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes(TODO_MIME)) {
                e.preventDefault();
                setDropAt(todos.length);
              }
            }}
            onDragLeave={() => setDropAt(null)}
            onDrop={(e) => onDrop(e, todos.length)}
          />
        )}
      </ListTag>
      {edit && (
        <input
          className="add-input"
          placeholder={checks ? 'Add new todo' : process ? 'Add step' : 'Add new item'}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && add()}
          onBlur={add}
        />
      )}
    </div>
  );
}

function exec(cmd: string, arg?: string) {
  document.execCommand(cmd, false, arg);
}

export function NoteBody({ panel, edit, update, noteDraft }: BodyProps) {
  const note = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!noteDraft) return;
    noteDraft.current = () => ({ html: note.current?.querySelector('.note-text')?.innerHTML });
    return () => { noteDraft.current = null; };
  }, [noteDraft]);
  return (
    <div className="note-body" ref={note}>
      {edit && <div className="note-tools" onMouseDown={(e) => e.preventDefault()}>
          <button title="Bold" aria-label="Bold" onClick={() => exec('bold')}>
            <Icon name="bold" className="ico" />
          </button>
          <button title="Italic" aria-label="Italic" onClick={() => exec('italic')}>
            <Icon name="italic" className="ico" />
          </button>
          <button title="Underline" aria-label="Underline" onClick={() => exec('underline')}>
            <Icon name="underline" className="ico" />
          </button>
          <button title="Bulleted list" aria-label="Bulleted list" onClick={() => exec('insertUnorderedList')}>
            <Icon name="bullets" className="ico" />
          </button>
          <button title="Numbered list" aria-label="Numbered list" onClick={() => exec('insertOrderedList')}>
            <Icon name="numbers" className="ico" />
          </button>
          <button title="Heading" aria-label="Heading" onClick={() => exec('formatBlock', 'h3')}>
            <Icon name="heading" className="ico" />
          </button>
          <button
            title="Link"
            aria-label="Link"
            onClick={() => {
              const url = safeUrl(window.prompt('Link address') || '');
              if (url) exec('createLink', url);
            }}
          >
            <Icon name="links" className="ico" />
          </button>
      </div>}
      <Editable value={panel.content} disabled={!edit} className="note-text" placeholder="Write something…" onCommit={(v) => update({ content: v })} />
    </div>
  );
}

export function TableBody({ panel, edit, update }: BodyProps) {
  const wrap = useRef<HTMLDivElement>(null);
  const html = panel.content || '<tbody><tr><th></th></tr></tbody>';
  const table = () => wrap.current?.querySelector('table') as HTMLTableElement | null;
  const commitDom = () => {
    const t = table();
    if (t) update({ content: clean(t.innerHTML) });
  };
  const cols = () => Math.max(1, ...[...(table()?.rows || [])].map((r) => r.cells.length));
  const addRow = () => {
    const t = table();
    if (!t) return;
    const row = (t.tBodies[0] || t.createTBody()).insertRow();
    for (let i = 0; i < cols(); i++) row.insertCell();
    commitDom();
  };
  const addCol = () => {
    const t = table();
    if (!t) return;
    [...t.rows].forEach((r, i) => {
      const cell = document.createElement(i === 0 && r.cells[0]?.tagName === 'TH' ? 'th' : 'td');
      r.appendChild(cell);
    });
    commitDom();
  };
  const removeRow = () => {
    const t = table();
    if (t && t.rows.length > 1) {
      t.deleteRow(t.rows.length - 1);
      commitDom();
    }
  };
  const removeCol = () => {
    const t = table();
    if (!t || cols() <= 1) return;
    [...t.rows].forEach((r) => r.cells.length && r.deleteCell(r.cells.length - 1));
    commitDom();
  };
  return (
    <div className="table-body">
      <div ref={wrap} className="table-wrap">
        <TableEditable html={html} edit={edit} onCommit={(v) => update({ content: v })} />
      </div>
      {edit && (
        <div className="table-tools">
          <button className="icon-btn" onClick={addRow} title="Add a row" aria-label="Add a row">
            <Icon name="rowAdd" />
          </button>
          <button className="icon-btn" onClick={addCol} title="Add a column" aria-label="Add a column">
            <Icon name="colAdd" />
          </button>
          <button onClick={removeRow}>− Row</button>
          <button onClick={removeCol}>− Column</button>
        </div>
      )}
    </div>
  );
}

function TableEditable({ html, edit, onCommit }: { html: string; edit: boolean; onCommit: (v: string) => void }) {
  // The table element itself is editable; its inner HTML is the stored value.
  const ref = useRef<HTMLTableElement | null>(null);
  const committed = useRef(html);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sync = (el: HTMLTableElement | null) => {
    ref.current = el;
    if (!el || el.contains(document.activeElement)) return;
    const c = clean(html);
    if (el.innerHTML !== c) el.innerHTML = c;
    committed.current = html;
  };
  const commit = () => {
    if (timer.current) clearTimeout(timer.current);
    const el = ref.current;
    if (!el) return;
    const v = clean(el.innerHTML);
    if (v !== committed.current) {
      committed.current = v;
      onCommit(v);
    }
  };
  return (
    <table
      ref={sync}
      className="data-table"
      contentEditable={edit}
      suppressContentEditableWarning
      onInput={() => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(commit, 800);
      }}
      onBlur={commit}
    />
  );
}

export function ProcessBody({ panel, edit, update }: BodyProps) {
  const steps: Step[] = Array.isArray(panel.steps) ? panel.steps : [];
  const set = (next: Step[]) => update({ steps: next });
  const patch = (id: string, f: Partial<Step>) => set(steps.map((s) => (s.id === id ? { ...s, ...f } : s)));
  const numbers = panel.showNumbers !== false;
  return (
    <div className="process-body">
      <ol className={`steps ${numbers ? '' : 'no-numbers'}`}>
        {steps.map((s, i) => (
          <li key={s.id}>
            <div className="step-head">
              {numbers && <span className="step-no">{i + 1}</span>}
              <Editable as="span" plain singleLine value={s.text} disabled={!edit} placeholder="Step" className="step-text" onCommit={(v) => patch(s.id, { text: v })} />
              <Editable as="span" plain singleLine value={s.time} disabled={!edit} placeholder="Time" className="step-time" onCommit={(v) => patch(s.id, { time: v })} />
              {edit && (
                <span className="row-actions">
                  {i > 0 && (
                    <button title="Move up" onClick={() => set(swap(steps, i, i - 1))}>
                      <Icon name="up" className="ico" />
                    </button>
                  )}
                  <button title="Delete step" onClick={() => set(steps.filter((x) => x.id !== s.id))}>
                    <Icon name="close" className="ico" />
                  </button>
                </span>
              )}
            </div>
            <Editable plain value={s.description} disabled={!edit} placeholder="Description" className="step-desc" onCommit={(v) => patch(s.id, { description: v })} />
          </li>
        ))}
      </ol>
      {edit && (
        <button className="add-button" onClick={() => set([...steps, { id: newId('step'), text: '', description: '', time: '' }])}>
          <Icon name="plus" className="ico" /> Add step
        </button>
      )}
    </div>
  );
}

function swap<T>(arr: T[], a: number, b: number): T[] {
  const next = [...arr];
  [next[a], next[b]] = [next[b], next[a]];
  return next;
}

export function QnaBody({ panel, edit, update }: BodyProps) {
  const qa: QA[] = Array.isArray(panel.qa) ? panel.qa : [];
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const set = (next: QA[]) => update({ qa: next });
  const patch = (id: string, f: Partial<QA>) => set(qa.map((q) => (q.id === id ? { ...q, ...f } : q)));
  return (
    <div className="qna-body">
      <ol className="qa-list">
        {qa.map((q) => (
          <li key={q.id}>
            <div className="qa-q">
              <button className="qa-toggle" onClick={() => setOpen({ ...open, [q.id]: !open[q.id] })} aria-label={open[q.id] ? 'Hide the answer' : 'Show the answer'} aria-expanded={!!open[q.id]}>
                <Icon name={open[q.id] ? 'down' : 'chevron'} className="ico" />
              </button>
              <Editable as="span" plain singleLine value={q.question} disabled={!edit} placeholder="Question" onCommit={(v) => patch(q.id, { question: v })} />
              {edit && (
                <span className="row-actions">
                  <button title="Delete" onClick={() => set(qa.filter((x) => x.id !== q.id))}>
                    <Icon name="close" className="ico" />
                  </button>
                </span>
              )}
            </div>
            {open[q.id] && (
              <Editable plain value={q.answer} disabled={!edit} placeholder="Answer" className="qa-a" onCommit={(v) => patch(q.id, { answer: v })} />
            )}
          </li>
        ))}
      </ol>
      {edit && (
        <button
          className="add-button"
          onClick={() => {
            const id = newId('qa');
            set([...qa, { id, question: '', answer: '' }]);
            setOpen({ ...open, [id]: true });
          }}
        >
          <Icon name="plus" className="ico" /> Add question
        </button>
      )}
    </div>
  );
}

export function LinksBody({ panel, edit, update }: BodyProps) {
  const links: LinkItem[] = Array.isArray(panel.links) ? panel.links : [];
  const [editing, setEditing] = useState<string | null>(null);
  // A new link is only saved once its form is saved, so Cancel leaves nothing behind.
  const [adding, setAdding] = useState<LinkItem | null>(null);
  const phone = useOnPhone(panel.id);
  const set = (next: LinkItem[]) => update({ links: next });
  const patch = (id: string, f: Partial<LinkItem>) => set(links.map((l) => (l.id === id ? { ...l, ...f } : l)));
  const startAdd = () => {
    setEditing(null);
    setAdding({ id: newId('link'), title: '', url: '', newTab: true });
  };
  const formFor = (l: LinkItem, isNew: boolean) => (
    <LinkForm
      link={l}
      onSave={(f) => {
        if (isNew) set([...links, { ...l, ...f }]);
        else patch(l.id, f);
        setEditing(null);
        setAdding(null);
      }}
      onCancel={() => {
        setEditing(null);
        setAdding(null);
      }}
    />
  );
  const editingLink = links.find((l) => l.id === editing);
  return (
    <div className="links-body">
      <ol className="link-list">
        {links.map((l) => (
          <li key={l.id}>
            {editing === l.id && !phone ? (
              formFor(l, false)
            ) : (
              <div className="link-row">
                <a href={safeUrl(l.url) || undefined} target={l.newTab ? '_blank' : undefined} rel="noopener noreferrer">
                  {l.title || l.url || 'Untitled link'}
                </a>
                {edit && (
                  <span className="row-actions">
                    <button title="Edit link" aria-label="Edit link" onClick={() => setEditing(l.id)}>
                      <Icon name="edit" className="ico" />
                    </button>
                    <button title="Delete link" aria-label="Delete link" onClick={() => set(links.filter((x) => x.id !== l.id))}>
                      <Icon name="close" className="ico" />
                    </button>
                  </span>
                )}
              </div>
            )}
          </li>
        ))}
        {adding && !phone && <li>{formFor(adding, true)}</li>}
      </ol>
      {edit && !(adding && !phone) && (
        <button className="add-button" onClick={startAdd}>
          <Icon name="plus" className="ico" /> Add link
        </button>
      )}
      {phone && (adding || editingLink) && (
        <Sheet title={adding ? 'Add link' : 'Edit link'} onClose={() => (setAdding(null), setEditing(null))}>
          {formFor((adding || editingLink)!, !!adding)}
        </Sheet>
      )}
    </div>
  );
}

function LinkForm({ link, onSave, onCancel }: { link: LinkItem; onSave: (f: Partial<LinkItem>) => void; onCancel: () => void }) {
  const [title, setTitle] = useState(link.title || '');
  const [url, setUrl] = useState(link.url || '');
  const [newTab, setNewTab] = useState(link.newTab !== false);
  return (
    <form
      className="link-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ title: title.trim(), url: safeUrl(url), newTab });
      }}
    >
      <input autoFocus placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
      <input placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} />
      <label>
        <input type="checkbox" checked={newTab} onChange={(e) => setNewTab(e.target.checked)} /> Open in new tab
      </label>
      <span className="link-form-actions">
        <button type="submit" className="primary">
          Save
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </span>
    </form>
  );
}

export function ImageBody({ panel, edit, update }: BodyProps) {
  const [url, setUrl] = useState(panel.url || '');
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const aiOn = useAi((s) => !!s.status?.configured);
  useEffect(() => setUrl(panel.url || ''), [panel.url]);
  const src = safeUrl(panel.url);
  const send = async (file: File | null) => {
    if (!file || !edit || busy) return;
    setBusy(true);
    const u = await uploadImage(file);
    setBusy(false);
    if (u) {
      setUrl(u);
      update({ url: u });
    }
  };
  const choose = async () => send(await pickImage());
  return (
    <div
      className={`image-body ${over ? 'drop-over' : ''}`}
      onDragOver={(e) => {
        if (!edit || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        const f = edit ? imageFromTransfer(e.dataTransfer) : null;
        setOver(false);
        if (!f) return;
        e.preventDefault();
        void send(f);
      }}
      onPaste={(e) => {
        const f = edit ? imageFromTransfer(e.clipboardData) : null;
        if (!f) return;
        e.preventDefault();
        void send(f);
      }}
    >
      {edit && !panel.hideUrl && (
        <form
          className="image-url"
          onSubmit={(e) => {
            e.preventDefault();
            update({ url: safeUrl(url) });
          }}
        >
          <input placeholder="Paste image link" aria-label="Image link" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button type="submit" className="icon-btn" title="Load the link" aria-label="Load the link">
            <Icon name="go" />
          </button>
          <button type="button" className="icon-btn image-upload" onClick={() => void choose()} disabled={busy} title="Upload a file" aria-label="Upload a file">
            <Icon name="upload" />
          </button>
          {aiOn && (
            <button type="button" className="icon-btn image-ai" onClick={() => openAiGenerate(panel.id)} title="Generate an image with AI" aria-label="Generate an image with AI" data-testid="image-ai">
              <Icon name="sparkle" />
            </button>
          )}
        </form>
      )}
      <div className="image-frame">
        {src ? (
          <img src={src} alt={panel.title || 'Image'} draggable={false} />
        ) : edit ? (
          <button className="image-empty image-pick" onClick={() => void choose()} disabled={busy} aria-label="Upload an image">
            <Icon name="image" className="pick-icon" />
            {busy ? (
              'Uploading…'
            ) : (
              <>
                <span className="pick-desktop">Upload an image, or drop or paste one here</span>
                <span className="pick-phone">Choose a photo</span>
              </>
            )}
          </button>
        ) : (
          <div className="image-empty">No image yet</div>
        )}
      </div>
      {!panel.hideCaption && (
        <Editable value={panel.caption} disabled={!edit} placeholder="Caption…" className="image-caption" onCommit={(v) => update({ caption: v })} />
      )}
    </div>
  );
}

export const BODIES: Record<string, (p: BodyProps) => JSX.Element> = {
  checklist: ListBody,
  list: ListBody,
  note: NoteBody,
  table: TableBody,
  process: ProcessBody,
  qna: QnaBody,
  links: LinksBody,
  image: ImageBody,
  video: VideoBody,
  widget: WidgetBody,
};

// Picks the body for a panel by its shape, so old and format 2 panels can
// sit on the same board.
export function bodyFor(p: Panel): ((props: BodyProps) => JSX.Element | null) | undefined {
  if (p.type === 'note' && p.doc && typeof p.doc === 'object') return NoteDocBody;
  if (p.type === 'table' && Array.isArray(p.columns)) return TableGridBody;
  return BODIES[p.type];
}

export const PANEL_TYPES: { type: string; label: string }[] = [
  { type: 'checklist', label: 'Checklist' },
  { type: 'list', label: 'List' },
  { type: 'note', label: 'Note' },
  { type: 'table', label: 'Table' },
  { type: 'process', label: 'Process' },
  { type: 'links', label: 'Links' },
  { type: 'image', label: 'Image' },
  { type: 'video', label: 'Video' },
  { type: 'qna', label: 'Q&A' },
  { type: 'widget', label: 'Widget' },
  { type: 'shelf', label: 'Shelf' },
  { type: 'area', label: 'Area' },
];

// The add-panel menu for an upgraded (format 2) board: one List type.
export const PANEL_TYPES_V2: { type: string; label: string }[] = [
  { type: 'list', label: 'List' },
  { type: 'note', label: 'Note' },
  { type: 'table', label: 'Table' },
  { type: 'links', label: 'Links' },
  { type: 'image', label: 'Image' },
  { type: 'video', label: 'Video' },
  { type: 'qna', label: 'Q&A' },
  { type: 'widget', label: 'Widget' },
  { type: 'shelf', label: 'Shelf' },
  { type: 'area', label: 'Area' },
];

export function blankPanelV2(type: string): Panel {
  const base = blankPanel(type);
  switch (type) {
    case 'list':
      return { id: base.id, type: 'list', title: 'List', panelBg: '', style: 'checklist', todos: [] };
    case 'note':
      return { id: base.id, type: 'note', title: 'Note', panelBg: '', doc: { type: 'doc', content: [{ type: 'paragraph' }] } };
    case 'table': {
      const cols = [0, 1, 2].map(() => ({ id: newId('col'), name: '' }));
      return { id: base.id, type: 'table', title: 'Table', panelBg: '', columns: cols, rows: [{ id: newId('row'), cells: {} }] };
    }
  }
  return base;
}

export function panelTypesFor(board: BoardData | null | undefined) {
  return boardFormat(board) >= FORMAT ? PANEL_TYPES_V2 : PANEL_TYPES;
}

export function blankFor(type: string, board: BoardData | null | undefined): Panel {
  return boardFormat(board) >= FORMAT ? blankPanelV2(type) : blankPanel(type);
}

export function blankPanel(type: string): Panel {
  const id = newId(type === 'qna' ? 'qna' : type);
  const label = PANEL_TYPES.find((t) => t.type === type)?.label || 'Panel';
  const base: Panel = { id, type, title: label, panelBg: '' };
  switch (type) {
    case 'checklist':
      return { ...base, todos: [] };
    case 'list':
      return { ...base, listStyle: 'ordered', todos: [] };
    case 'note':
      return { ...base, content: '' };
    case 'table':
      return { ...base, content: '<tbody><tr><th></th><th></th><th></th></tr><tr><td></td><td></td><td></td></tr></tbody>' };
    case 'process':
      return { ...base, showNumbers: true, steps: [] };
    case 'qna':
      return { ...base, qa: [] };
    case 'links':
      return { ...base, links: [] };
    case 'image':
      return { ...base, url: '', caption: '', hideUrl: false, hideCaption: false };
    case 'video':
      return { ...base, videos: [], caption: '', hideCaption: false };
    case 'widget':
      return { ...base, widgetHtml: '', widgetData: null };
    case 'shelf':
      return { ...base, items: [] };
    case 'area':
      return { ...base, panelBg: '#3a4a5e', url: '', fit: 'cover' };
  }
  return base;
}
