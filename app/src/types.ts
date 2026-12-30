// Board data as stored by the PHP API. Panels keep the old app's shapes
// (see persistence.js in the repo root) so both apps can read each other's
// boards. Fields starting with "_" are sync metadata written by sync.php.

export type Layout = { left: number; top: number; width: number; height: number; zIndex: number };

export type Todo = {
  id: string;
  text?: string;
  checked?: boolean;
  date?: string;
  description?: string;
  time?: string; // process-style lists
  subtasks?: Subtask[] | string;
};
export type Subtask = { id: string; text?: string; checked?: boolean; date?: string; dueDate?: string; description?: string; time?: string };
export type Step = { id: string; text?: string; description?: string; time?: string };
export type QA = { id: string; question?: string; answer?: string };
export type LinkItem = { id: string; title?: string; url?: string; newTab?: boolean };
export type VideoItem = { id: string; url: string; title?: string };
export type ShelfEntry = {
  kind?: 'panel' | 'note' | 'process';
  title?: string;
  panel?: { id?: string; type?: string; title?: string; html?: string; layout?: Partial<Layout> | null; item?: Panel };
  note?: Panel;
  process?: Panel;
};

export type Panel = {
  id: string;
  type: string;
  title?: string;
  panelBg?: string;
  contentLocked?: boolean;
  lastShelfId?: string;
  layoutDesktop?: Partial<Layout>;
  location?: { top?: number; left?: number };
  size?: { width?: number; height?: number };
  zIndex?: number;
  // type-specific
  todos?: Todo[];
  listStyle?: 'ordered' | 'unordered';
  style?: 'checklist' | 'bullets' | 'numbers' | 'process'; // format 2 lists
  doc?: import('@tiptap/core').JSONContent; // format 2 notes
  columns?: { id: string; name: string }[]; // format 2 tables
  rows?: { id: string; cells: Record<string, string> }[];
  content?: string;
  steps?: Step[];
  showNumbers?: boolean;
  qa?: QA[];
  links?: LinkItem[];
  videos?: VideoItem[]; // Video panels: YouTube links
  url?: string;
  caption?: string;
  hideUrl?: boolean;
  hideCaption?: boolean;
  fit?: 'cover' | 'contain'; // Area panels: how the image fills the area
  widgetHtml?: string; // Widget panels: one self-contained HTML file
  widgetData?: unknown; // Widget panels: JSON the widget saves through the bridge
  widgetSources?: string[]; // Widget panels: ids of tables and lists it reads live
  items?: ShelfEntry[];
  // sync metadata
  _rev?: number;
  _crev?: number;
  _lrev?: number;
  [key: string]: unknown;
};

export type BoardSettings = {
  backgroundMode?: 'image' | 'color';
  background?: string;
  backgroundColor?: string;
  opacity?: number;
  fontSize?: number;
  showTitle?: boolean;
  theme?: 'dark' | 'light';
  isPublic?: boolean;
  isDefault?: boolean;
  format?: number; // 2 once the board is upgraded for the new app
  aiBrief?: string; // sent with every AI request on this board
};

export type BoardData = {
  title: string;
  settings: BoardSettings;
  panels: Record<string, Panel>;
  order: string[];
};

type OpBase = { opId: string };
export type Op = OpBase &
  (
    | { type: 'create_panel'; panel: Panel }
    | { type: 'update_content'; panelId: string; baseRev: number; fields: Partial<Panel> }
    | { type: 'update_layout'; panelId: string; layout: Partial<Layout> }
    | { type: 'delete_panel'; panelId: string }
    | { type: 'update_board'; title?: string; settings?: Partial<BoardSettings> }
    | { type: 'move_to_shelf'; panelId: string; shelfId: string }
    | { type: 'move_from_shelf'; shelfId: string; entryIndex: number; entryId?: string; panel: Panel; layout?: Partial<Layout> }
    | { type: 'move_item'; fromPanelId: string; toPanelId: string; itemId: string; toIndex?: number; intoItemId?: string }
    | { type: 'move_to_board'; panelId: string; targetBoardId: string }
    | { type: 'archive_panel'; panelId: string }
    | { type: 'restore_archive'; archiveId: string; layout?: Partial<Layout> }
  );

// Distributes Omit over the union so callers can build an op without an id.
export type OpInput = Op extends infer O ? (O extends Op ? Omit<O, 'opId'> : never) : never;

export type OpResult = {
  opId: string;
  status: 'applied' | 'conflict' | 'duplicate' | 'rejected';
  reason?: string;
  copyId?: string;
  original?: string;
  rev?: number;
};

export type Access = { edit: boolean; owner: boolean };
