import type { JSX } from 'react';
import { useRef, useState, type DragEvent } from 'react';
import type { LinkItem, Panel, QA, Step, Subtask, Todo } from '../types';
import { Editable } from '../ui/Editable';
import { clean, safeUrl } from '../html';
import { newId } from '../board';
import { dispatch } from '../store';

export type BodyProps = {
  panel: Panel;
  edit: boolean;
  update: (fields: Partial<Panel>) => void;
};

const TODO_MIME = 'application/x-draggle-todo';

function isOverdue(date: string | undefined) {
  if (!date) return false;
  const d = new Date(date);
  if (isNaN(d.getTime())) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return d < today;
}

// Checklist and List share one body (they merge into one List panel later).
export function ListBody({ panel, edit, update }: BodyProps) {
  const checks = panel.type === 'checklist';
  const todos: Todo[] = Array.isArray(panel.todos) ? panel.todos : [];
  const [draft, setDraft] = useState('');
  const [dropAt, setDropAt] = useState<number | null>(null);
  const ordered = panel.type === 'list' && panel.listStyle !== 'unordered';

  const setTodos = (next: Todo[]) => update({ todos: next });
  const patch = (id: string, fields: Partial<Todo>) => setTodos(todos.map((t) => (t.id === id ? { ...t, ...fields } : t)));
  const subs = (t: Todo): Subtask[] => (Array.isArray(t.subtasks) ? t.subtasks : []);
  const patchSub = (t: Todo, sid: string, fields: Partial<Subtask>) =>
    patch(t.id, { subtasks: subs(t).map((s) => (s.id === sid ? { ...s, ...fields } : s)) });

  const add = () => {
    const text = draft.trim();
    if (!text) return;
    setTodos([...todos, { id: newId('todo'), text: clean(text), checked: false, date: '', description: '', subtasks: [] }]);
    setDraft('');
  };

  const onDrop = (e: DragEvent, index: number) => {
    const raw = e.dataTransfer.getData(TODO_MIME);
    setDropAt(null);
    if (!raw) return;
    e.preventDefault();
    const { panelId, itemId } = JSON.parse(raw) as { panelId: string; itemId: string };
    if (panelId === panel.id) {
      const from = todos.findIndex((t) => t.id === itemId);
      if (from < 0) return;
      const next = [...todos];
      const [moved] = next.splice(from, 1);
      next.splice(from < index ? index - 1 : index, 0, moved);
      setTodos(next);
    } else {
      dispatch({ type: 'move_item', fromPanelId: panelId, toPanelId: panel.id, itemId, toIndex: index });
    }
  };

  const ListTag = ordered ? 'ol' : 'ul';
  return (
    <div className="list-body">
      <ListTag className={`todo-list ${ordered ? 'ordered' : ''} ${checks ? 'checks' : ''}`}>
        {todos.map((t, i) => (
          <li
            key={t.id}
            className={`todo ${t.checked ? 'done' : ''} ${dropAt === i ? 'drop-before' : ''}`}
            draggable={edit}
            onDragStart={(e) => {
              e.dataTransfer.setData(TODO_MIME, JSON.stringify({ panelId: panel.id, itemId: t.id }));
              e.stopPropagation();
            }}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes(TODO_MIME)) {
                e.preventDefault();
                setDropAt(i);
              }
            }}
            onDragLeave={() => setDropAt(null)}
            onDrop={(e) => onDrop(e, i)}
          >
            <div className="todo-row">
              {checks && (
                <input type="checkbox" checked={!!t.checked} disabled={!edit} onChange={(e) => patch(t.id, { checked: e.target.checked })} />
              )}
              <Editable as="span" value={t.text} disabled={!edit} singleLine className="todo-text" onCommit={(v) => patch(t.id, { text: v })} />
              {t.date && <span className={`due ${isOverdue(t.date) && !t.checked ? 'overdue' : ''}`}>{t.date}</span>}
              {edit && (
                <span className="row-actions">
                  <button title="Add subitem" onClick={() => patch(t.id, { subtasks: [...subs(t), { id: newId('subtask'), text: '', checked: false, dueDate: '' }] })}>
                    +
                  </button>
                  <button
                    title="Due date"
                    onClick={() => {
                      const d = window.prompt('Due date (YYYY-MM-DD), blank to clear', t.date || '');
                      if (d !== null) patch(t.id, { date: d.trim() });
                    }}
                  >
                    📅
                  </button>
                  <button title="Delete" onClick={() => setTodos(todos.filter((x) => x.id !== t.id))}>
                    ×
                  </button>
                </span>
              )}
            </div>
            {subs(t).length > 0 && (
              <ul className="subtasks">
                {subs(t).map((s) => (
                  <li key={s.id} className={s.checked ? 'done' : ''}>
                    {checks && (
                      <input type="checkbox" checked={!!s.checked} disabled={!edit} onChange={(e) => patchSub(t, s.id, { checked: e.target.checked })} />
                    )}
                    <Editable as="span" value={s.text} disabled={!edit} singleLine placeholder="Subitem" onCommit={(v) => patchSub(t, s.id, { text: v })} />
                    {s.dueDate && <span className={`due ${isOverdue(s.dueDate) && !s.checked ? 'overdue' : ''}`}>{s.dueDate}</span>}
                    {edit && (
                      <span className="row-actions">
                        <button title="Delete subitem" onClick={() => patch(t.id, { subtasks: subs(t).filter((x) => x.id !== s.id) })}>
                          ×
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
          placeholder={checks ? 'Add new todo' : 'Add new item'}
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

export function NoteBody({ panel, edit, update }: BodyProps) {
  return (
    <div className="note-body">
      {edit && (
        <div className="note-tools" onMouseDown={(e) => e.preventDefault()}>
          <button title="Bold" onClick={() => exec('bold')}>
            <b>B</b>
          </button>
          <button title="Italic" onClick={() => exec('italic')}>
            <i>I</i>
          </button>
          <button title="Underline" onClick={() => exec('underline')}>
            <u>U</u>
          </button>
          <button title="Bulleted list" onClick={() => exec('insertUnorderedList')}>
            •
          </button>
          <button title="Numbered list" onClick={() => exec('insertOrderedList')}>
            1.
          </button>
          <button title="Heading" onClick={() => exec('formatBlock', 'h3')}>
            H
          </button>
          <button
            title="Link"
            onClick={() => {
              const url = safeUrl(window.prompt('Link address') || '');
              if (url) exec('createLink', url);
            }}
          >
            🔗
          </button>
        </div>
      )}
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
          <button onClick={addRow}>+ Row</button>
          <button onClick={addCol}>+ Column</button>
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
                      ↑
                    </button>
                  )}
                  <button title="Delete step" onClick={() => set(steps.filter((x) => x.id !== s.id))}>
                    ×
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
          + Add step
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
              <button className="qa-toggle" onClick={() => setOpen({ ...open, [q.id]: !open[q.id] })}>
                {open[q.id] ? '▾' : '▸'}
              </button>
              <Editable as="span" plain singleLine value={q.question} disabled={!edit} placeholder="Question" onCommit={(v) => patch(q.id, { question: v })} />
              {edit && (
                <span className="row-actions">
                  <button title="Delete" onClick={() => set(qa.filter((x) => x.id !== q.id))}>
                    ×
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
          + Add question
        </button>
      )}
    </div>
  );
}

export function LinksBody({ panel, edit, update }: BodyProps) {
  const links: LinkItem[] = Array.isArray(panel.links) ? panel.links : [];
  const [editing, setEditing] = useState<string | null>(null);
  const set = (next: LinkItem[]) => update({ links: next });
  const patch = (id: string, f: Partial<LinkItem>) => set(links.map((l) => (l.id === id ? { ...l, ...f } : l)));
  return (
    <div className="links-body">
      <ol className="link-list">
        {links.map((l) => (
          <li key={l.id}>
            {editing === l.id ? (
              <LinkForm
                link={l}
                onSave={(f) => {
                  patch(l.id, f);
                  setEditing(null);
                }}
                onCancel={() => setEditing(null)}
              />
            ) : (
              <div className="link-row">
                <a href={safeUrl(l.url) || undefined} target={l.newTab ? '_blank' : undefined} rel="noopener noreferrer">
                  {l.title || l.url || 'Untitled link'}
                </a>
                {edit && (
                  <span className="row-actions">
                    <button title="Edit link" onClick={() => setEditing(l.id)}>
                      ✎
                    </button>
                    <button title="Delete link" onClick={() => set(links.filter((x) => x.id !== l.id))}>
                      ×
                    </button>
                  </span>
                )}
              </div>
            )}
          </li>
        ))}
      </ol>
      {edit && (
        <button
          className="add-button"
          onClick={() => {
            const id = newId('link');
            set([...links, { id, title: '', url: '', newTab: true }]);
            setEditing(id);
          }}
        >
          + Add link
        </button>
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
      <span>
        <button type="submit">Save</button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </span>
    </form>
  );
}

export function ImageBody({ panel, edit, update }: BodyProps) {
  const [url, setUrl] = useState(panel.url || '');
  const src = safeUrl(panel.url);
  return (
    <div className="image-body">
      {edit && !panel.hideUrl && (
        <form
          className="image-url"
          onSubmit={(e) => {
            e.preventDefault();
            update({ url: safeUrl(url) });
          }}
        >
          <input placeholder="Paste image URL" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button type="submit">Load</button>
        </form>
      )}
      <div className="image-frame">{src ? <img src={src} alt={panel.title || 'Image'} draggable={false} /> : <div className="image-empty">No image yet</div>}</div>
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
};

export const PANEL_TYPES: { type: string; label: string }[] = [
  { type: 'checklist', label: 'Checklist' },
  { type: 'list', label: 'List' },
  { type: 'note', label: 'Note' },
  { type: 'table', label: 'Table' },
  { type: 'process', label: 'Process' },
  { type: 'links', label: 'Links' },
  { type: 'image', label: 'Image' },
  { type: 'qna', label: 'Q&A' },
  { type: 'shelf', label: 'Shelf' },
];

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
    case 'shelf':
      return { ...base, items: [] };
  }
  return base;
}
