import type { Layout, Panel, ShelfEntry, Todo, Subtask } from './types';
import { newId } from './board';

// The old app stores panels kept on a shelf as raw page HTML. This turns a
// shelf entry (old or new shape) back into panel data, following the old
// app's serializePanelInner (persistence.js).

export function entryToPanel(entry: ShelfEntry): Panel | null {
  if (entry.panel?.item && typeof entry.panel.item === 'object') {
    return { ...entry.panel.item, id: entry.panel.item.id || entry.panel.id || newId('panel') };
  }
  if (entry.panel?.html) {
    const p = panelFromHtml(entry.panel.html);
    if (p) {
      if (entry.panel.title) p.title = entry.panel.title;
      return p;
    }
  }
  const data = entry.note || entry.process;
  if (data && typeof data === 'object') {
    const d = data as Panel & { position?: { x?: number; y?: number } };
    const type = entry.note ? 'note' : 'process';
    const out: Panel = { ...d, type, id: d.id || newId(type) };
    if (d.position && !d.location) out.location = { left: d.position.x ?? 0, top: d.position.y ?? 0 };
    delete (out as Record<string, unknown>).position;
    return out;
  }
  return null;
}

function styleLayout(el: HTMLElement): Layout {
  const n = (v: string) => Math.round(parseFloat(v) || 0);
  return {
    left: Math.max(0, n(el.style.left)),
    top: Math.max(0, n(el.style.top)),
    width: n(el.style.width) || 400,
    height: n(el.style.height) || 300,
    zIndex: n(el.style.zIndex),
  };
}

function text(el: Element | null | undefined) {
  return (el?.textContent || '').trim();
}

function todosFrom(root: Element, withChecks: boolean): Todo[] {
  return [...root.querySelectorAll('.todo-item')].map((li) => {
    const content = li.querySelector('.todo-content');
    const subtasks: Subtask[] = [...li.querySelectorAll('.subtask')].map((s) => ({
      id: s.id || newId('subtask'),
      text: s.querySelector('.editable')?.innerHTML || '',
      checked: !!(s.querySelector('.todo-checkbox') as HTMLInputElement | null)?.hasAttribute('checked'),
      dueDate: s.getAttribute('data-due-date') || '',
      description: '',
    }));
    const todo: Todo = {
      id: li.id || newId('todo'),
      text: content?.querySelector('.editable')?.innerHTML || '',
      date: text(content?.querySelector('.due-by')),
      description: '',
      subtasks,
    };
    if (withChecks) {
      const box = content?.querySelector('.todo-checkbox') as HTMLInputElement | null;
      todo.checked = !!box?.hasAttribute('checked') || !!content?.classList.contains('completed');
    }
    return todo;
  });
}

export function panelFromHtml(html: string): Panel | null {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const el = doc.querySelector('.panel') as HTMLElement | null;
  if (!el) return null;
  const layout = styleLayout(el);
  const titleEl = el.querySelector('.panel-title') as HTMLInputElement | null;
  const base: Panel = {
    id: el.id || newId('panel'),
    type: '',
    title: titleEl?.getAttribute('value') ?? text(titleEl),
    panelBg: el.style.backgroundColor || '',
    layoutDesktop: layout,
  };
  const c = el.classList;
  if (c.contains('checklist')) return { ...base, type: 'checklist', todos: todosFrom(el, true) };
  if (c.contains('list-panel')) {
    return { ...base, type: 'list', listStyle: c.contains('list-unordered') ? 'unordered' : 'ordered', todos: todosFrom(el, false) };
  }
  if (c.contains('note')) {
    const body = el.querySelector('.ql-editor') || el.querySelector('.note-body') || el.querySelector('.note-editor');
    return { ...base, type: 'note', content: body?.innerHTML || '' };
  }
  if (c.contains('table-panel')) return { ...base, type: 'table', content: el.querySelector('table')?.innerHTML || '' };
  if (c.contains('process-panel')) {
    return {
      ...base,
      type: 'process',
      showNumbers: !c.contains('process-hide-numbers'),
      steps: [...el.querySelectorAll('.process-list li')].map((li) => ({
        id: li.querySelector('.process-item')?.id || newId('step'),
        text: text(li.querySelector('.process-item')),
        description: text(li.querySelector('.process-description')),
        time: li.getAttribute('data-time') || text(li.querySelector('.process-time')),
      })),
    };
  }
  if (c.contains('qa-panel')) {
    return {
      ...base,
      type: 'qna',
      qa: [...el.querySelectorAll('.qa-list li')].map((li) => ({
        id: li.querySelector('.qa-question')?.id || newId('qa'),
        question: text(li.querySelector('.qa-question')),
        answer: text(li.querySelector('.qa-answer')),
      })),
    };
  }
  if (c.contains('links-panel')) {
    return {
      ...base,
      type: 'links',
      links: [...el.querySelectorAll('.link-item')].map((li) => ({
        id: li.id || newId('link'),
        title: text(li),
        url: li.getAttribute('data-url') || '',
        newTab: li.getAttribute('data-new-tab') === 'true',
      })),
    };
  }
  if (c.contains('image-panel')) {
    return {
      ...base,
      type: 'image',
      url: el.getAttribute('data-image-url') || (el.querySelector('.image-url-input') as HTMLInputElement | null)?.getAttribute('value') || '',
      hideUrl: c.contains('image-controls-hidden'),
      caption: el.querySelector('.image-caption')?.innerHTML || '',
      hideCaption: c.contains('image-caption-hidden'),
    };
  }
  return null;
}
