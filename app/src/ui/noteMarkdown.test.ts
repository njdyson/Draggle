import { describe, expect, it } from 'vitest';
import { noteToMarkdown } from './noteMarkdown';

describe('the Operator note copy format', () => {
  it('keeps headings, separate paragraphs, list order and common formatting', () => {
    const actual = noteToMarkdown({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Plan' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Important', marks: [{ type: 'bold' }] }] },
        { type: 'orderedList', attrs: { start: 3 }, content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'One' }] }] },
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Two' }] }] },
        ] },
      ],
    });
    expect(actual).toBe('## Plan\n\n**Important**\n\n3. One\n4. Two');
  });

  it('does not turn typed HTML or unsafe links into active content', () => {
    const actual = noteToMarkdown({
      type: 'paragraph',
      content: [
        { type: 'text', text: '<b>safe</b>' },
        { type: 'text', text: ' click', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
      ],
    });
    expect(actual).toBe('&lt;b&gt;safe&lt;/b&gt; click');
  });

  it('preserves normal links and keeps backticks inside code blocks', () => {
    const code = String.fromCharCode(96).repeat(3);
    const actual = noteToMarkdown({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Operator', marks: [
          { type: 'link', attrs: { href: 'https://example.org/a(b)' } },
        ] }] },
        { type: 'codeBlock', content: [{ type: 'text', text: code }] },
      ],
    });
    expect(actual).toBe('[Operator](https://example.org/a%28b%29)\n\n' + code + String.fromCharCode(96) + '\n' + code + '\n' + code + String.fromCharCode(96));
  });
});
