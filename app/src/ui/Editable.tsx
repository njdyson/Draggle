import { useEffect, useLayoutEffect, useRef } from 'react';
import { clean, escapeText } from '../html';

type Props = {
  value: string | undefined;
  onCommit: (value: string) => void;
  disabled?: boolean;
  plain?: boolean; // store plain text rather than HTML
  singleLine?: boolean; // Enter finishes editing
  onEnter?: () => void;
  placeholder?: string;
  className?: string;
  as?: 'div' | 'span';
  testId?: string;
};

// An uncontrolled contentEditable. It takes new values from the board only
// while it is not focused, so a change arriving from another device never
// moves the caret mid-sentence. Edits are committed on blur, and after a
// short pause while typing.
export function Editable({ value, onCommit, disabled, plain, singleLine, onEnter, placeholder, className, as = 'div', testId }: Props) {
  const ref = useRef<HTMLElement | null>(null);
  const committed = useRef(value ?? '');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || document.activeElement === el) return;
    const html = plain ? escapeText(value ?? '') : clean(value);
    if (el.innerHTML !== html) el.innerHTML = html;
    committed.current = value ?? '';
  }, [value, plain]);

  // Typing is never lost to a reload or a closed tab: the pending text is
  // committed (into the saved local queue) as the page goes away.
  useEffect(() => {
    const flush = () => timer.current && commitRef.current();
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      if (timer.current) {
        clearTimeout(timer.current);
        commitRef.current();
      }
    };
  }, []);

  const read = () => {
    const el = ref.current;
    if (!el) return committed.current;
    return plain ? plainText(el).replace(/\n+$/, '') : clean(el.innerHTML);
  };

  const commit = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const v = read();
    if (v !== committed.current) {
      committed.current = v;
      onCommit(v);
    }
  };

  const commitRef = useRef(commit);
  commitRef.current = commit;

  const Tag = as;
  return (
    <Tag
      ref={(el: HTMLElement | null) => {
        ref.current = el;
      }}
      className={`editable ${className || ''}`}
      contentEditable={!disabled}
      suppressContentEditableWarning
      data-placeholder={placeholder}
      data-testid={testId}
      spellCheck
      onInput={() => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(commit, 800);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (singleLine && e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          commit();
          if (onEnter) onEnter();
          else (e.currentTarget as HTMLElement).blur();
        }
        if (e.key === 'Escape') (e.currentTarget as HTMLElement).blur();
      }}
      onPaste={(e) => {
        if (!plain && !singleLine) return;
        e.preventDefault();
        const text = e.clipboardData.getData('text/plain');
        document.execCommand('insertText', false, singleLine ? text.replace(/\s*\n\s*/g, ' ') : text);
      }}
    />
  );
}

// innerText follows CSS text-transform, so an uppercase-styled table heading
// would be saved in capitals. Read such text from an untransformed copy.
function plainText(el: HTMLElement): string {
  if (getComputedStyle(el).textTransform === 'none') return el.innerText || '';
  const copy = document.createElement('div');
  copy.style.cssText = 'position:fixed;left:-9999px;top:0;white-space:pre-wrap;text-transform:none';
  copy.innerHTML = el.innerHTML;
  document.body.appendChild(copy);
  const text = copy.innerText || '';
  copy.remove();
  return text;
}
