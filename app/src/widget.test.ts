// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { widgetDocument, widgetTitle, WIDGET_CSP } from './widget';

const theme = { mode: 'dark' as const, text: '#fff', muted: '#999', accent: '#69f', line: '#333', font: 'system-ui' };

describe('widget document', () => {
  it('puts the content policy before any of the widget’s own markup', () => {
    const doc = widgetDocument('<!DOCTYPE html><html lang="en"><head><script>evil()</script><title>T</title></head><body>x</body></html>', { data: null, theme, edit: true });
    const csp = doc.indexOf('Content-Security-Policy');
    expect(csp).toBeGreaterThan(0);
    expect(csp).toBeLessThan(doc.indexOf('evil()'));
    expect(doc.match(/<!doctype/gi)).toHaveLength(1);
    expect(doc).toContain(WIDGET_CSP.replace(/'/g, "'"));
    expect(doc).toContain("connect-src 'none'");
  });

  it('cannot be broken out of by saved data', () => {
    const doc = widgetDocument('<div></div>', { data: { s: '</script><script>bad()</script>' }, theme, edit: false });
    expect(doc).not.toContain('</script><script>bad()');
    expect(doc).toContain('\\u003c/script>');
  });

  it('reads a title', () => {
    expect(widgetTitle('<title> Loan &amp; savings </title>')).toBe('Loan & savings');
    expect(widgetTitle('<div></div>')).toBe('');
  });
});
