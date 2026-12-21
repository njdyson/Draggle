import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import type { JSONContent } from '@tiptap/core';
import { NOTE_EXTENSIONS } from '../format2';
import { safeUrl } from '../html';
import type { BodyProps } from './bodies';
import { Icon, type IconName } from '../ui/Icon';
import { useAi } from '../ai';
import { useApp } from '../store';
import { NoteAiDialog, type NoteRange } from '../ui/AiNote';

// A format 2 note: an editor document saved as JSON. Like Editable, it
// takes new content from the board only while it is not focused, commits
// on blur and after a short pause, and commits as the page goes away.
export default function NoteDocBody({ panel, edit, update, noteDraft }: BodyProps) {
  const committed = useRef<string>(JSON.stringify(panel.doc ?? null));
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const updateRef = useRef(update);
  const aiOn = useAi((s) => !!s.status?.configured);
  const board = useApp((s) => s.board.local);
  const [aiRange, setAiRange] = useState<NoteRange | null>(null);
  updateRef.current = update;

  const editor = useEditor({
    extensions: NOTE_EXTENSIONS,
    content: (panel.doc as JSONContent) || { type: 'doc', content: [{ type: 'paragraph' }] },
    editable: edit,
    editorProps: { attributes: { class: 'note-text note-doc', 'aria-label': 'Note' } },
    onUpdate: () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => commitRef.current(), 800);
    },
    onBlur: () => commitRef.current(),
  });

  const commit = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!editor || editor.isDestroyed) return;
    const doc = editor.getJSON();
    const json = JSON.stringify(doc);
    if (json !== committed.current) {
      committed.current = json;
      updateRef.current({ doc });
    }
  };
  const commitRef = useRef(commit);
  commitRef.current = commit;

  // Content from elsewhere (another device, undo of an upgrade).
  useEffect(() => {
    if (!editor || editor.isDestroyed || editor.isFocused) return;
    const json = JSON.stringify(panel.doc ?? null);
    if (json === committed.current) return;
    committed.current = json;
    editor.commands.setContent((panel.doc as JSONContent) || { type: 'doc', content: [] }, { emitUpdate: false });
  }, [editor, panel.doc]);

  useEffect(() => {
    editor?.setEditable(edit);
  }, [editor, edit]);

  useEffect(() => {
    const flush = () => timer.current && commitRef.current();
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      flush();
    };
  }, []);

  useLayoutEffect(() => {
    if (!noteDraft || !editor) return;
    noteDraft.current = () => editor.isDestroyed ? {} : { doc: editor.getJSON() };
    return () => { noteDraft.current = null; };
  }, [editor, noteDraft]);

  const state = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e
        ? {
            bold: e.isActive('bold'),
            italic: e.isActive('italic'),
            underline: e.isActive('underline'),
            bullets: e.isActive('bulletList'),
            numbers: e.isActive('orderedList'),
            heading: e.isActive('heading'),
            link: e.isActive('link'),
          }
        : null,
  });

  if (!editor) return null;
  const chain = () => editor.chain().focus();
  const tool = (icon: IconName, title: string, active: boolean | undefined, run: () => void) => (
    <button title={title} aria-label={title} aria-pressed={active === undefined ? undefined : !!active} className={active ? 'active' : ''} onClick={run}>
      <Icon name={icon} className="ico" />
    </button>
  );
  return (
    <div className="note-body">
      {edit && <div className="note-tools" onMouseDown={(e) => e.preventDefault()}>
          {tool('bold', 'Bold', state?.bold, () => chain().toggleBold().run())}
          {tool('italic', 'Italic', state?.italic, () => chain().toggleItalic().run())}
          {tool('underline', 'Underline', state?.underline, () => chain().toggleUnderline().run())}
          {tool('bullets', 'Bulleted list', state?.bullets, () => chain().toggleBulletList().run())}
          {tool('numbers', 'Numbered list', state?.numbers, () => chain().toggleOrderedList().run())}
          {tool('heading', 'Heading', state?.heading, () => chain().toggleHeading({ level: 3 }).run())}
          {tool('links', 'Link', state?.link, () => {
            if (editor.isActive('link')) {
              chain().unsetLink().run();
              return;
            }
            const url = safeUrl(window.prompt('Link address') || '');
            if (url) chain().extendMarkRange('link').setLink({ href: url }).run();
          })}
          {aiOn &&
            board &&
            tool('sparkle', 'AI: continue from the cursor, or rewrite the selected text', undefined, () => {
              const { from, to } = editor.state.selection;
              setAiRange({ from, to });
            })}
      </div>}
      <EditorContent editor={editor} />
      {aiRange && board && <NoteAiDialog editor={editor} range={aiRange} panel={panel} board={board} close={() => setAiRange(null)} />}
    </div>
  );
}
