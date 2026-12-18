import { describe, expect, it } from 'vitest';
import { clean, toPlain } from './html';

describe('clean', () => {
  it('keeps entities saved by the old app instead of showing them literally', () => {
    const d = document.createElement('div');
    d.innerHTML = clean('Systemise operations&nbsp;');
    expect(d.textContent).toBe('Systemise operations\u00a0');
    expect(toPlain('Fish &amp; chips')).toBe('Fish & chips');
  });
  it('escapes plain text', () => {
    expect(clean('a < b & c')).toBe('a &lt; b &amp; c');
  });
  it('strips scripts from entity text', () => {
    expect(clean('x&nbsp;&lt;script&gt;')).not.toContain('<script');
  });
});
