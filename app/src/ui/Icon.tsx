// Flat line icons, one stroke colour (currentColor).

export type IconName = 'list' | 'note' | 'shelf' | 'table' | 'links' | 'image' | 'video' | 'qna' | 'area' | 'widget' | 'search' | 'plus' | 'chevron' | 'back' | 'user' | 'down' | 'more' | 'calendar' | 'lock' | 'key' | 'upload' | 'go' | 'sparkle' | 'close' | 'edit' | 'up' | 'external' | 'bold' | 'italic' | 'underline' | 'bullets' | 'numbers' | 'heading' | 'rowAdd' | 'colAdd' | 'boardOut';

const PATHS: Record<IconName, string> = {
  list: 'm4 7 2 2 3-3M4 15l2 2 3-3M13 8h7M13 16h7',
  note: 'M6 3h9l4 4v14H6zM9 11h7M9 15h7',
  shelf: 'M4 4h16v6H4zM4 14h16v6H4z',
  table: 'M3 4h18v16H3zM3 10h18M9 10v10',
  links: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  image: 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6M15 9h.01',
  video: 'M3 5h18v14H3zM10 9v6l5-3z',
  qna: 'M8 9a4 4 0 1 1 5 3.9V15M13 19h.01',
  area: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4',
  widget: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM16.5 13v7M13 16.5h7',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-3.5-3.5',
  plus: 'M12 5v14M5 12h14',
  chevron: 'm9 6 6 6-6 6',
  back: 'm15 6-6 6 6 6',
  user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21c1.5-4 4.5-6 8-6s6.5 2 8 6',
  down: 'm6 9 6 6 6-6',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  upload: 'M12 15V4M7 9l5-5 5 5M4 15v5h16v-5',
  go: 'M5 12h14M13 6l6 6-6 6',
  sparkle: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 16v4M17 18h4',
  close: 'M6 6l12 12M18 6 6 18',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  up: 'M12 19V5M6 11l6-6 6 6',
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  bold: 'M7 4h6a4 4 0 0 1 0 8H7zM7 12h7a4 4 0 0 1 0 8H7z',
  italic: 'M10 4h8M6 20h8M14 4l-4 16',
  underline: 'M7 4v7a5 5 0 0 0 10 0V4M5 20h14',
  bullets: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  numbers: 'M10 6h10M10 12h10M10 18h10M4 5l1.5-1V9M3.5 14.5a1.5 1.5 0 1 1 2.5 1.2L3.5 19H6',
  heading: 'M6 4v16M18 4v16M6 12h12',
  rowAdd: 'M3 4h18v7H3zM12 15v6M9 18h6',
  colAdd: 'M3 3h8v18H3zM18 9v6M15 12h6',
  boardOut: 'M4 10h16v10H4zM12 3v9M8.5 6.5 12 3l3.5 3.5',
  key: 'M8 14a4 4 0 1 1 0-8 4 4 0 0 1 0 8zM11 11l9 0M17 11v3M20 11v2',
};

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg className={`m-svg ${className || ''}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
