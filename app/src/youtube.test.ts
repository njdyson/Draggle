import { describe, expect, it } from 'vitest';
import { embedUrl, parseTime, parseYouTube, thumbnailUrl, watchUrl } from './youtube';

describe('parseYouTube', () => {
  it('reads the common link shapes', () => {
    expect(parseYouTube('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toEqual({ id: 'dQw4w9WgXcQ' });
    expect(parseYouTube('youtube.com/watch?v=dQw4w9WgXcQ&feature=share')).toEqual({ id: 'dQw4w9WgXcQ' });
    expect(parseYouTube('https://m.youtube.com/watch?v=dQw4w9WgXcQ')).toEqual({ id: 'dQw4w9WgXcQ' });
    expect(parseYouTube('https://youtu.be/dQw4w9WgXcQ?si=abc')).toEqual({ id: 'dQw4w9WgXcQ' });
    expect(parseYouTube('https://www.youtube.com/shorts/dQw4w9WgXcQ')).toEqual({ id: 'dQw4w9WgXcQ' });
    expect(parseYouTube('https://www.youtube.com/live/dQw4w9WgXcQ')).toEqual({ id: 'dQw4w9WgXcQ' });
    expect(parseYouTube('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ')).toEqual({ id: 'dQw4w9WgXcQ' });
    expect(parseYouTube('dQw4w9WgXcQ')).toEqual({ id: 'dQw4w9WgXcQ' });
  });
  it('keeps start times and playlists', () => {
    expect(parseYouTube('https://youtu.be/dQw4w9WgXcQ?t=95')).toEqual({ id: 'dQw4w9WgXcQ', start: 95 });
    expect(parseYouTube('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m35s')).toEqual({ id: 'dQw4w9WgXcQ', start: 95 });
    expect(parseYouTube('https://www.youtube.com/watch?v=dQw4w9WgXcQ#t=2m')).toEqual({ id: 'dQw4w9WgXcQ', start: 120 });
    expect(parseYouTube('https://www.youtube.com/playlist?list=PLabcdefghijk')).toEqual({ list: 'PLabcdefghijk' });
    expect(parseYouTube('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabcdefghijk')).toEqual({ id: 'dQw4w9WgXcQ', list: 'PLabcdefghijk' });
  });
  it('refuses other sites and bad ids', () => {
    expect(parseYouTube('https://vimeo.com/12345')).toBeNull();
    expect(parseYouTube('https://evil.example/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(parseYouTube('https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(parseYouTube('https://www.youtube.com/watch?v=short')).toBeNull();
    expect(parseYouTube('https://www.youtube.com/@channel')).toBeNull();
    expect(parseYouTube('javascript:alert(1)')).toBeNull();
    expect(parseYouTube('')).toBeNull();
  });
});

describe('addresses', () => {
  it('embeds without cookies and with the start time', () => {
    expect(embedUrl({ id: 'dQw4w9WgXcQ', start: 95 }, true)).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=95&autoplay=1&rel=0&playsinline=1');
    expect(embedUrl({ list: 'PLabcdefghijk' })).toBe('https://www.youtube-nocookie.com/embed/videoseries?list=PLabcdefghijk&rel=0&playsinline=1');
    expect(thumbnailUrl({ id: 'dQw4w9WgXcQ' })).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    expect(watchUrl({ id: 'dQw4w9WgXcQ', start: 5 })).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5s');
  });
  it('parses times', () => {
    expect(parseTime('1h2m3s')).toBe(3723);
    expect(parseTime('42')).toBe(42);
    expect(parseTime('abc')).toBeUndefined();
  });
});
