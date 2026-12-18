// YouTube links for Video panels: what a pasted link points at, and the
// addresses to embed it and show its thumbnail.

export type YouTubeRef = { id?: string; list?: string; start?: number };

const ID = /^[A-Za-z0-9_-]{11}$/;
const LIST = /^[A-Za-z0-9_-]{10,64}$/;
const HOSTS = /^(www\.|m\.|music\.)?(youtube\.com|youtube-nocookie\.com)$/i;

// "90", "90s", "1m30s", "1h2m3s" -> seconds.
export function parseTime(t: string | null | undefined): number | undefined {
  if (!t) return undefined;
  const s = t.trim().toLowerCase();
  if (/^\d+s?$/.test(s)) return parseInt(s, 10) || undefined;
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(s);
  if (!m || !(m[1] || m[2] || m[3])) return undefined;
  const secs = (+(m[1] || 0)) * 3600 + (+(m[2] || 0)) * 60 + +(m[3] || 0);
  return secs || undefined;
}

export function parseYouTube(input: string | null | undefined): YouTubeRef | null {
  let raw = String(input || '').trim();
  if (!raw) return null;
  if (ID.test(raw)) return { id: raw };
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean);
  let id: string | undefined;
  if (host === 'youtu.be' || host === 'www.youtu.be') id = parts[0];
  else if (HOSTS.test(host)) {
    if (parts[0] === 'watch') id = u.searchParams.get('v') || undefined;
    else if (['embed', 'shorts', 'live', 'v', 'e'].includes(parts[0]) && parts[1] !== 'videoseries') id = parts[1];
    else if (parts[0] !== 'playlist' && !(parts[0] === 'embed' && parts[1] === 'videoseries')) return null;
  } else return null;
  if (id && !ID.test(id)) return null;
  const listRaw = u.searchParams.get('list');
  const list = listRaw && LIST.test(listRaw) ? listRaw : undefined;
  if (!id && !list) return null;
  const hashT = /(?:^|&)t=([^&]+)/.exec(u.hash.slice(1))?.[1];
  const start = parseTime(u.searchParams.get('t') || u.searchParams.get('start') || hashT);
  return { ...(id ? { id } : {}), ...(list ? { list } : {}), ...(start ? { start } : {}) };
}

export function embedUrl(ref: YouTubeRef, autoplay = false): string {
  const q = new URLSearchParams();
  if (ref.list) q.set('list', ref.list);
  if (ref.start) q.set('start', String(ref.start));
  if (autoplay) q.set('autoplay', '1');
  q.set('rel', '0');
  q.set('playsinline', '1');
  return `https://www.youtube-nocookie.com/embed/${ref.id || 'videoseries'}?${q.toString()}`;
}

export function thumbnailUrl(ref: YouTubeRef): string {
  return ref.id ? `https://i.ytimg.com/vi/${ref.id}/hqdefault.jpg` : '';
}

// The canonical link to open the video on YouTube itself.
export function watchUrl(ref: YouTubeRef): string {
  if (!ref.id && ref.list) return `https://www.youtube.com/playlist?list=${ref.list}`;
  const q = new URLSearchParams({ v: ref.id || '' });
  if (ref.list) q.set('list', ref.list);
  if (ref.start) q.set('t', `${ref.start}s`);
  return `https://www.youtube.com/watch?${q.toString()}`;
}

// Best effort: the video's title from YouTube's oEmbed endpoint, or null.
export async function fetchTitle(ref: YouTubeRef): Promise<string | null> {
  try {
    const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl(ref))}`);
    if (!r.ok) return null;
    const j = (await r.json()) as { title?: unknown };
    return typeof j.title === 'string' && j.title.trim() ? j.title.trim().slice(0, 200) : null;
  } catch {
    return null;
  }
}
