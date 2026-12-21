import { useEffect, useRef, useState } from 'react';
import type { VideoItem } from '../types';
import type { BodyProps } from './bodies';
import { Editable } from '../ui/Editable';
import { newId } from '../board';
import { toast } from '../ui/Notices';
import { Icon } from '../ui/Icon';
import { embedUrl, fetchTitle, parseYouTube, thumbnailUrl, watchUrl } from '../youtube';

// A Video panel: one or more YouTube videos, one shown at a time, with notes.
// The player only loads when you press play, so a board full of videos
// opens as fast as a board of images.
export default function VideoBody({ panel, edit, update }: BodyProps) {
  const videos: VideoItem[] = Array.isArray(panel.videos) ? panel.videos.filter((v) => v && typeof v.url === 'string') : [];
  const latest = useRef(videos);
  latest.current = videos;
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [draft, setDraft] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);

  const current = videos.find((v) => v.id === currentId) || videos[0];
  const ref = current ? parseYouTube(current.url) : null;
  useEffect(() => setPlaying(false), [current?.id, current?.url]);

  const set = (next: VideoItem[]) => update({ videos: next });
  const choose = (id: string) => {
    setCurrentId(id);
    setPlaying(false);
  };

  const add = () => {
    const parsed = parseYouTube(draft);
    if (!parsed) {
      toast('That doesn’t look like a YouTube link.');
      return;
    }
    const item: VideoItem = { id: newId('vid'), url: watchUrl(parsed), title: '' };
    set([...videos, item]);
    setDraft('');
    choose(item.id);
    void fetchTitle(parsed).then((title) => {
      if (!title) return;
      const now = latest.current;
      if (!now.some((v) => v.id === item.id && !v.title)) return;
      update({ videos: now.map((v) => (v.id === item.id ? { ...v, title } : v)) });
    });
  };

  const label = (v: VideoItem, i: number) => v.title || `Video ${i + 1}`;

  return (
    <div className="video-body">
      {edit && (
        <form
          className="video-add"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <input placeholder="Paste a YouTube link" value={draft} onChange={(e) => setDraft(e.target.value)} data-testid="video-url" />
          <button type="submit" className="icon-btn" disabled={!draft.trim()} title="Add the video" aria-label="Add the video">
            <Icon name="plus" />
          </button>
        </form>
      )}
      <div className="video-frame">
        {!current ? (
          <div className="video-empty">
            <Icon name="video" className="pick-icon" />
            <span>{edit ? 'Paste a YouTube link to add a video' : 'No video yet'}</span>
          </div>
        ) : !ref ? (
          <div className="video-empty">This video link can’t be played</div>
        ) : playing ? (
          <iframe
            src={embedUrl(ref, true)}
            title={current.title || 'YouTube video'}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        ) : (
          <button
            className="video-poster"
            onClick={() => setPlaying(true)}
            title={`Play ${current.title || 'video'}`}
            data-testid="video-play"
          >
            {ref.id && <img className="video-thumb" src={thumbnailUrl(ref)} alt="" draggable={false} />}
            <span className="video-play" aria-hidden="true">
              <svg viewBox="0 0 68 48">
                <path d="M66.5 7.7a8.5 8.5 0 0 0-6-6C55.3.3 34 .3 34 .3s-21.3 0-26.5 1.4a8.5 8.5 0 0 0-6 6C.2 13 .2 24 .2 24s0 11 1.3 16.3a8.5 8.5 0 0 0 6 6C12.7 47.7 34 47.7 34 47.7s21.3 0 26.5-1.4a8.5 8.5 0 0 0 6-6C67.8 35 67.8 24 67.8 24s0-11-1.3-16.3z" fill="#f00" />
                <path d="M45 24 27 14v20" fill="#fff" />
              </svg>
            </span>
            {!ref.id && <span className="video-poster-label">Playlist</span>}
          </button>
        )}
      </div>
      {(videos.length > 1 || (edit && videos.length > 0)) && (
        <ol className="video-list">
          {videos.map((v, i) => (
            <li key={v.id} className={v.id === current?.id ? 'current' : ''}>
              {renaming === v.id ? (
                <form
                  className="video-rename"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const title = String(new FormData(e.currentTarget).get('title') || '').trim();
                    set(videos.map((x) => (x.id === v.id ? { ...x, title } : x)));
                    setRenaming(null);
                  }}
                >
                  <input name="title" autoFocus defaultValue={v.title || ''} placeholder={`Video ${i + 1}`} onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)} />
                  <button type="submit">Save</button>
                </form>
              ) : (
                <>
                  <button className="video-pick" onClick={() => choose(v.id)} title={v.url}>
                    {label(v, i)}
                  </button>
                  <span className="row-actions">
                    <a href={v.url} target="_blank" rel="noopener noreferrer" title="Open on YouTube" aria-label="Open on YouTube">
                      <Icon name="external" className="ico" />
                    </a>
                    {edit && (
                      <>
                        <button title="Rename" aria-label="Rename" onClick={() => setRenaming(v.id)}>
                          <Icon name="edit" className="ico" />
                        </button>
                        <button title="Move up" aria-label="Move up" disabled={i === 0} onClick={() => set(videos.map((x, j) => (j === i - 1 ? v : j === i ? videos[i - 1] : x)))}>
                          <Icon name="up" className="ico" />
                        </button>
                        <button title="Remove video" aria-label="Remove video" onClick={() => set(videos.filter((x) => x.id !== v.id))}>
                          <Icon name="close" className="ico" />
                        </button>
                      </>
                    )}
                  </span>
                </>
              )}
            </li>
          ))}
        </ol>
      )}
      {!panel.hideCaption && <Editable value={panel.caption} disabled={!edit} placeholder="Notes…" className="video-notes" onCommit={(v) => update({ caption: v })} />}
    </div>
  );
}
