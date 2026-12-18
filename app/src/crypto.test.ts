import { describe, expect, it } from 'vitest';
import { contentOf, decryptContent, encryptContent, isPlainKey } from './crypto';
import type { Panel } from './types';

describe('panel encryption', () => {
  it('round-trips content and hides it from the ciphertext', async () => {
    const content = { style: 'checklist', todos: [{ id: 't1', text: 'Secret plan', checked: false }] };
    const enc = await encryptContent(content, 'correct horse');
    expect(enc.ct).not.toContain('Secret');
    expect(await decryptContent(enc, 'correct horse')).toEqual(content);
  });

  it('rejects a wrong passphrase', async () => {
    const enc = await encryptContent({ a: 1 }, 'right one');
    await expect(decryptContent(enc, 'wrong one')).rejects.toBeTruthy();
  });

  it('keeps title, colour and layout out of the encrypted content', () => {
    const p: Panel = { id: 'p1', type: 'note', title: 'T', panelBg: '#fff', layoutDesktop: { left: 1 }, doc: { type: 'doc' }, _rev: 3 };
    expect(Object.keys(contentOf(p))).toEqual(['doc']);
    expect(isPlainKey('_frev')).toBe(true);
  });
});
