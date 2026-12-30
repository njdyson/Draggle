// End-to-end tests: the built app in a real browser against the real PHP
// API and a scratch database. Run with the site served so that /next/ is
// app/dist and the PHP files are at the root, e.g.
//
//   BASE_URL=http://127.0.0.1:8099 node e2e/run.mjs
//
// Each test registers a fresh account, so it can run against any scratch
// database. Never point it at draggle.app.
import { createRequire } from 'module';
import assert from 'assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8099').replace(/\/$/, '');
if (/draggle\.app/.test(BASE)) throw new Error('Refusing to run against the live site');
const APP = `${BASE}/`;

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const results = [];

async function test(name, fn) {
  if (process.env.E2E_ONLY && !name.includes(process.env.E2E_ONLY)) return;
  const contexts = [];
  const newPage = async (opts = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, ...opts });
    contexts.push(ctx);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.log(`    [pageerror] ${e.message}`));
    return page;
  };
  try {
    await fn(newPage);
    results.push([name, true]);
    console.log(`  ok   ${name}`);
  } catch (e) {
    results.push([name, false]);
    console.log(`  FAIL ${name}\n       ${String(e.stack || e).split('\n').slice(0, 4).join('\n       ')}`);
  } finally {
    for (const c of contexts) await c.close();
  }
}

let seq = 0;
async function register(page) {
  const email = `e2e-${Date.now()}-${seq++}@test.invalid`;
  await page.goto(APP);
  await page.getByText('Create an account').click();
  await page.getByPlaceholder('Email').fill(email);
  await page.getByPlaceholder('Password', { exact: true }).fill('secret123');
  await page.getByPlaceholder('Confirm password').fill('secret123');
  await page.getByRole('button', { name: 'Create account' }).click();
  await saved(page);
  return email;
}

async function login(page, email) {
  await page.goto(APP);
  await page.getByPlaceholder('Email').fill(email);
  await page.getByPlaceholder('Password', { exact: true }).fill('secret123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await saved(page);
}

async function saved(page, timeout = 10000) {
  await page.getByTestId('sync-status').filter({ hasText: /(^|\s)Saved$|View only/ }).waitFor({ timeout });
}

async function addPanel(page, label) {
  await page.getByRole('button', { name: '+ Panel' }).click();
  await page.locator('.tb-menu').getByRole('button', { name: label, exact: true }).click();
  const panel = page.locator('.panel').last();
  await panel.waitFor();
  return panel;
}

async function addTodo(panel, text) {
  await panel.getByPlaceholder(/Add new/).fill(text);
  await panel.getByPlaceholder(/Add new/).press('Enter');
}

async function boardJson(page) {
  return page.evaluate(async () => {
    const id = new URL(location.href).searchParams.get('board');
    const t = localStorage.getItem('authToken');
    const r = await fetch(`/sync.php?board=${id}`, { headers: { Authorization: `Bearer ${t}` } });
    return r.json();
  });
}

async function catchUp(page) {
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
}

console.log(`End-to-end tests against ${BASE}`);

await test('edits save and survive a reload', async (newPage) => {
  const page = await newPage();
  await register(page);
  const list = await addPanel(page, 'List');
  await addTodo(list, 'Buy milk');
  await addTodo(list, 'Call Sam');
  await list.locator('input[type=checkbox]').first().check();
  const note = await addPanel(page, 'Note');
  await note.locator('.note-text').click();
  await page.keyboard.type('Hello from the new app');
  await page.locator('.viewport').click({ position: { x: 1300, y: 800 } });
  await saved(page);
  await page.reload();
  await page.getByText('Call Sam').waitFor();
  await page.getByText('Hello from the new app').waitFor();
  assert.equal(await page.locator('.panel input[type=checkbox]').first().isChecked(), true);
});

await test('subitem checkboxes line up with their text', async (newPage) => {
  const page = await newPage();
  const email = await register(page);
  const list = await addPanel(page, 'List');
  await addTodo(list, 'Parent');
  for (const text of ['First subitem', 'Second subitem']) {
    await list.locator('.todo-row').hover();
    await list.getByTitle('Add subitem').click();
    const sub = list.locator('.subtasks .todo-text').last();
    await sub.click();
    await page.keyboard.type(text);
    await sub.blur();
  }
  await saved(page);
  const offsets = (root) =>
    root.locator('.subtasks li').evaluateAll((rows) =>
      rows.map((li) => {
        const mid = (r) => r.top + r.height / 2;
        const words = document.createRange();
        words.selectNodeContents(li.querySelector('.todo-text'));
        return Math.abs(mid(li.querySelector('input').getBoundingClientRect()) - mid(words.getBoundingClientRect()));
      }),
    );
  const check = (found) => assert.ok(found.length === 2 && found.every((d) => d <= 2), `off by ${found}`);
  check(await offsets(list));
  if (process.env.E2E_SHOT) await list.screenshot({ path: `${process.env.E2E_SHOT}-desktop.png` });

  const phone = await newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await login(phone, email);
  await phone.locator('.mobile-item').first().click();
  await phone.locator('.mobile-panel').getByText('Second subitem').waitFor();
  if (process.env.E2E_SHOT) await phone.screenshot({ path: `${process.env.E2E_SHOT}-phone.png` });
  check(await offsets(phone.locator('.mobile-panel')));
});

await test('holding a list item over another makes it a subitem', async (newPage) => {
  const page = await newPage();
  await register(page);
  await addPanel(page, 'List');
  const list = page.locator('.panel').nth(0);
  for (const t of ['Alpha', 'Bravo', 'Charlie', 'Delta']) await addTodo(list, t);
  const row = (p, text) => p.locator('.todo-row').filter({ hasText: text });
  // Picks a row up by its blank right side and takes it to another row.
  const dragTo = async (from, to, part) => {
    const a = await from.boundingBox();
    await page.mouse.move(a.x + a.width * 0.6, a.y + a.height / 2);
    await page.mouse.down();
    const b = await to.boundingBox();
    await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * part, { steps: 6 });
    // Playwright sends dragover only for a move that stays on one element.
    await page.mouse.move(b.x + b.width * 0.5 + 2, b.y + b.height * part);
  };
  const tree = async (i) => {
    await saved(page);
    return (await boardJson(page)).items[i].todos.map((t) => [t.text, ...(t.subtasks || []).map((s) => s.text)].join('>'));
  };

  // A quick drop still reorders.
  await dragTo(row(list, 'Delta'), row(list, 'Bravo'), 0.6);
  assert.equal(await page.locator('.nest-into').count(), 0);
  await page.mouse.up();
  assert.deepEqual(await tree(0), ['Alpha', 'Delta', 'Bravo', 'Charlie']);

  // So does a slow one on the top edge.
  await dragTo(row(list, 'Charlie'), row(list, 'Delta'), 0.1);
  await page.waitForTimeout(1000);
  assert.equal(await page.locator('.nest-into').count(), 0);
  await page.mouse.up();
  assert.deepEqual(await tree(0), ['Alpha', 'Charlie', 'Delta', 'Bravo']);

  // Holding nests, and an item over itself does nothing.
  await dragTo(row(list, 'Bravo'), row(list, 'Alpha'), 0.6);
  await page.locator('.nest-into').waitFor({ timeout: 2000 });
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT });
  await page.mouse.up();
  assert.equal(await page.locator('.nest-into, .drop-before').count(), 0);
  assert.deepEqual(await tree(0), ['Alpha>Bravo', 'Charlie', 'Delta']);
  await dragTo(row(list, 'Delta'), row(list, 'Delta'), 0.6);
  await page.waitForTimeout(1000);
  assert.equal(await page.locator('.nest-into').count(), 0);
  await page.mouse.up();

  // An item with subitems keeps them, on the same level, in another list too.
  const other = await addPanel(page, 'List');
  const head = await other.locator('.grip').boundingBox();
  await page.mouse.move(head.x + 5, head.y + 5);
  await page.mouse.down();
  await page.mouse.move(head.x + 505, head.y + 5, { steps: 6 });
  await page.mouse.up();
  await addTodo(other, 'Echo');
  await saved(page);
  await dragTo(row(list, 'Alpha'), row(other, 'Echo'), 0.6);
  await page.locator('.nest-into').waitFor({ timeout: 2000 });
  await page.mouse.up();
  assert.deepEqual(await tree(1), ['Echo>Alpha>Bravo']);
  assert.deepEqual(await tree(0), ['Charlie', 'Delta']);
  await page.reload();
  await page.locator('.subtasks').getByText('Bravo').waitFor();
});

await test('reloading straight after typing keeps the text', async (newPage) => {
  const page = await newPage();
  await register(page);
  const note = await addPanel(page, 'Note');
  await saved(page);
  await note.locator('.note-text').click();
  await page.keyboard.type('Typed then reloaded at once');
  await page.reload();
  await page.getByText('Typed then reloaded at once').waitFor({ timeout: 8000 });
  await saved(page);
  const data = await boardJson(page);
  assert.match(JSON.stringify(data.items[0].doc), /Typed then reloaded at once/);
});

// Stand in for the Operator popup: verify the real menu action reaches the
// existing origin/nonce handshake without creating a production note.
async function fakeOperator(page) {
  await page.evaluate(() => {
    const frame = document.createElement('iframe');
    frame.hidden = true;
    document.body.append(frame);
    const popup = frame.contentWindow;
    const calls = [];
    window.operatorTest = calls;
    window.open = (url) => {
      const target = new URL(url);
      calls.push({ url });
      popup.postMessage = (payload, origin) => calls.push({ payload, origin });
      const reply = (type) => window.dispatchEvent(new MessageEvent('message', {
        origin: target.origin, source: popup, data: { channel: 'draggle-to-operator/v1', nonce: target.hash.slice(1), type },
      }));
      setTimeout(() => { reply('ready'); reply('ready'); reply('saved'); }, 0);
      return popup;
    };
  });
}

async function checkOperatorMenu(page, shell, text) {
  const action = shell.getByRole('button', { name: 'Send to Operator', exact: true });
  assert.equal(await action.count(), 0, 'no action on the canvas');
  await shell.locator('.note-text').fill(text);
  await shell.getByRole('button', { name: 'Panel menu', exact: true }).click();
  await shell.locator('.panel-menu').getByRole('button', { name: 'Send to Operator', exact: true }).click();
  // Wait for this send, not the toast from a previous send on the same page.
  await page.waitForFunction(() => window.operatorTest.length >= 2);
  await page.getByText('Note copied to Operator.').last().waitFor();
  const calls = await page.evaluate(() => window.operatorTest);
  assert.equal(calls.length, 2, 'one popup and one message despite repeated ready events');
  const url = new URL(calls[0].url);
  assert.equal(url.origin + url.pathname, 'https://operator.psybob.uk/import/draggle');
  const { ref, ...payload } = calls[1].payload;
  assert.match(ref, /^[^/]+\/[^/]+$/, 'names the note, so sending it again updates the same one');
  assert.deepEqual({ origin: calls[1].origin, payload }, { origin: url.origin, payload: {
    channel: 'draggle-to-operator/v1', nonce: url.hash.slice(1), type: 'note', title: 'Menu note', markdown: text,
  }});
  assert.equal(await action.count(), 0, 'menu closes after sending');
  assert.equal(await shell.locator('.note-text').innerText(), text, 'sending does not replace the original');
}

// Sends the list open in shell and gives back what Operator was sent.
async function sendList(page, shell) {
  await fakeOperator(page);
  await shell.getByRole('button', { name: 'Panel menu', exact: true }).click();
  await shell.locator('.panel-menu').getByRole('button', { name: 'Send to Operator', exact: true }).click();
  await page.waitForFunction(() => window.operatorTest.length >= 2);
  await page.getByText('List copied to Operator.').last().waitFor();
  const calls = await page.evaluate(() => window.operatorTest);
  assert.equal(calls.length, 2, 'one popup and one message');
  const { nonce, channel, ref, ...list } = calls[1].payload;
  assert.equal(channel, 'draggle-to-operator/v1');
  assert.match(ref, /\/menu-list$/);
  return list;
}

await test('Send to Operator sends a list from the board, full screen and a phone', async (newPage) => {
  const page = await newPage();
  const email = await register(page);
  const list = { id: 'menu-list', type: 'list', style: 'process', showNumbers: true, title: 'Bake bread',
    todos: [{ id: 'a', text: 'Mix &amp; rest', checked: false, date: '2026-12-24', description: 'Gently', time: '10 min',
      subtasks: [{ id: 's', text: 'Weigh', checked: false, date: '', description: '' }] }],
    layoutDesktop: { left: 300, top: 220, width: 380, height: 300, zIndex: 1 } };
  const created = await api(page, 'POST', '/board.php', { boardTitle: 'List board', settings: { format: 2 }, items: [list] });
  await page.goto(`${APP}?board=${created.body.boardId}`);
  await saved(page);
  const shell = page.getByTestId('panel-menu-list');
  const want = { type: 'list', title: 'Bake bread', style: 'process', showNumbers: true, items: [
    { text: 'Mix & rest', checked: false, date: '2026-12-24', description: 'Gently', time: '10 min',
      subtasks: [{ text: 'Weigh', checked: false, date: '', description: '' }] }] };
  assert.deepEqual(await sendList(page, shell), want);

  // An edit made just before sending goes too.
  await shell.locator('.todo-row .todo-text').first().fill('Mix well');
  assert.equal((await sendList(page, shell)).items[0].text, 'Mix well');
  await shell.hover();
  await shell.getByLabel('Open full screen').click();
  assert.equal((await sendList(page, page.getByRole('dialog', { name: 'Bake bread' }))).items[0].text, 'Mix well');
  await saved(page);

  const phone = await newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await login(phone, email);
  await phone.goto(`${APP}?board=${created.body.boardId}`);
  await phone.locator('.mobile-item', { hasText: 'Bake bread' }).first().click();
  assert.equal((await sendList(phone, phone.locator('.mobile-panel'))).items[0].text, 'Mix well');
});

for (const format of [1, 2]) {
  await test(`Send to Operator lives in the panel menu (format ${format})`, async (newPage) => {
    const page = await newPage();
    await register(page);
    const note = { id: 'menu-note', type: 'note', title: 'Menu note', content: '<p>Original</p>',
      layoutDesktop: { left: 300, top: 220, width: 380, height: 220, zIndex: 1 } };
    if (format === 2) note.doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Original' }] }] };
    const created = await api(page, 'POST', '/board.php', { boardTitle: 'Menu board', settings: { format }, items: [note] });
    await page.goto(`${APP}?board=${created.body.boardId}`);
    await saved(page);
    await fakeOperator(page);
    const shell = page.getByTestId('panel-menu-note');
    await shell.locator(format === 2 ? '.note-doc' : '.editable.note-text').waitFor();
    await checkOperatorMenu(page, shell, `Fresh draft in format ${format}`);

    if (format === 2) {
      await shell.hover();
      await shell.getByLabel('Open full screen').click();
      await fakeOperator(page);
      await checkOperatorMenu(page, page.getByRole('dialog', { name: 'Menu note' }), 'Fresh draft in full screen');
    }
  });
}

await test('Send to Operator lives in the phone note header menu', async (newPage) => {
  const desk = await newPage();
  const email = await register(desk);
  const note = await addPanel(desk, 'Note');
  await note.getByLabel('Panel title').fill('Menu note');
  await note.getByLabel('Panel title').press('Enter');
  await saved(desk);
  const phone = await newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await login(phone, email);
  await phone.locator('.mobile-item', { hasText: 'Menu note' }).first().click();
  await fakeOperator(phone);
  await checkOperatorMenu(phone, phone.locator('.mobile-panel'), 'Fresh draft in phone view');
});

await test('dragging and resizing a panel saves its layout', async (newPage) => {
  const page = await newPage();
  await register(page);
  const panel = await addPanel(page, 'Note');
  const head = panel.locator('.panel-head .grip');
  const box = await head.boundingBox();
  await page.mouse.move(box.x + 5, box.y + 5);
  await page.mouse.down();
  await page.mouse.move(box.x + 205, box.y + 105, { steps: 8 });
  await page.mouse.up();
  const handle = panel.locator('.resize-handle');
  const hb = await handle.boundingBox();
  await page.mouse.move(hb.x + 8, hb.y + 8);
  await page.mouse.down();
  await page.mouse.move(hb.x + 108, hb.y + 58, { steps: 6 });
  await page.mouse.up();
  await saved(page);
  const data = await boardJson(page);
  const l = data.items[0].layoutDesktop;
  const zoom = Number((await page.getByTestId('zoom-level').innerText()).replace('%', '')) / 100;
  assert.ok(Math.abs(l.left - (60 + 200 / zoom)) <= 10 || l.left > 100, `moved: ${JSON.stringify(l)}`);
  assert.ok(l.width >= 420 + 90 / zoom - 10, `resized: ${JSON.stringify(l)}`);
});

await test('two devices see each other’s changes', async (newPage) => {
  const a = await newPage();
  const email = await register(a);
  const list = await addPanel(a, 'List');
  await addTodo(list, 'From desktop');
  await saved(a);
  const b = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await login(b, email);
  await b.getByTestId('mobile-list').waitFor();
  await b.locator('.mobile-item').first().click();
  await b.getByText('From desktop').waitFor();
  await addTodo(b.locator('.mobile-panel'), 'From phone');
  await saved(b);
  await catchUp(a);
  await a.getByText('From phone').waitFor({ timeout: 5000 });
  // The desktop moves the panel while the phone edits text: both kept.
  const head = a.locator('.panel .grip').first();
  const box = await head.boundingBox();
  await a.mouse.move(box.x + 4, box.y + 4);
  await a.mouse.down();
  await a.mouse.move(box.x + 304, box.y + 4, { steps: 6 });
  await a.mouse.up();
  await addTodo(b.locator('.mobile-panel'), 'Second from phone');
  await saved(a);
  await saved(b);
  const data = await boardJson(a);
  const p = data.items[0];
  assert.ok(p.layoutDesktop.left > 200, 'desktop move kept');
  assert.deepEqual(p.todos.map((t) => t.text), ['From desktop', 'From phone', 'Second from phone']);
});

await test('an idle tab never saves', async (newPage) => {
  const page = await newPage();
  await register(page);
  await addPanel(page, 'Note');
  await saved(page);
  const posts = [];
  page.on('request', (r) => r.method() === 'POST' && r.url().includes('sync.php') && posts.push(r.url()));
  await catchUp(page);
  await page.mouse.move(700, 600);
  await page.waitForTimeout(1500);
  assert.equal(posts.length, 0);
});

await test('edits made offline are kept and sent when back online', async (newPage) => {
  const page = await newPage();
  await register(page);
  const list = await addPanel(page, 'List');
  await saved(page);
  await page.context().setOffline(true);
  await addTodo(list, 'Written offline');
  await page.getByTestId('sync-status').filter({ hasText: /Offline|retry/ }).waitFor({ timeout: 8000 });
  const queued = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('draggle.outbox')).length);
  assert.equal(queued, 1, 'change waits in the local queue');
  await page.context().setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await saved(page, 15000);
  const data = await boardJson(page);
  assert.equal(data.items[0].todos[0].text, 'Written offline');
});

await test('switching boards mid-edit loses nothing', async (newPage) => {
  const page = await newPage();
  await register(page);
  const list = await addPanel(page, 'List');
  await saved(page);
  const firstUrl = page.url();
  page.once('dialog', (d) => d.accept('Second board'));
  await page.getByTestId('board-picker').click();
  await addTodo(list, 'Typed just before switching');
  await page.getByRole('button', { name: '+ New board' }).click();
  await page.getByTestId('board-picker').filter({ hasText: 'Second board' }).waitFor();
  await saved(page);
  await page.goto(firstUrl);
  await page.getByText('Typed just before switching').waitFor({ timeout: 5000 });
});

await test('a panel only goes on a shelf when dropped on the "Add to shelf" box, with undo', async (newPage) => {
  const page = await newPage();
  await register(page);
  await addPanel(page, 'Shelf');
  const note = await addPanel(page, 'Note');
  await note.locator('.panel-title').fill('Shelve me');
  await note.locator('.panel-title').press('Enter');
  // Move the note well away from the shelf first.
  let box = await note.locator('.grip').boundingBox();
  await page.mouse.move(box.x + 4, box.y + 4);
  await page.mouse.down();
  await page.mouse.move(box.x + 600, box.y + 4, { steps: 6 });
  await page.mouse.up();
  await saved(page);
  // Drop on the shelf body but not on the box: stays on the board, beside the shelf.
  const shelf = page.locator('.panel-shelf');
  box = await note.locator('.grip').boundingBox();
  const sb = await shelf.boundingBox();
  await page.mouse.move(box.x + 4, box.y + 4);
  await page.mouse.down();
  await page.mouse.move(sb.x + 40, sb.y + sb.height - 60, { steps: 10 });
  await page.getByText('Add to shelf').waitFor();
  await page.mouse.up();
  await saved(page);
  assert.equal(await page.locator('.panel').count(), 2, 'not shelved');
  const nb = await note.boundingBox();
  assert.ok(nb.x >= sb.x + sb.width, 'placed beside the shelf, not under it');
  // Now drop on the box.
  box = await note.locator('.grip').boundingBox();
  await page.mouse.move(box.x + 4, box.y + 4);
  await page.mouse.down();
  await page.mouse.move(sb.x + 60, sb.y + 80, { steps: 10 });
  const zone = page.locator('.shelf-zone');
  const zb = await zone.boundingBox();
  await page.mouse.move(zb.x + zb.width / 2, zb.y + zb.height / 2, { steps: 4 });
  await page.mouse.up();
  await page.locator('.shelf-title', { hasText: 'Shelve me' }).waitFor();
  assert.equal(await page.locator('.panel').count(), 1, 'shelved');
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.locator('.panel', { has: page.locator('.panel-title[value="Shelve me"]') }).waitFor();
  await saved(page);
  const data = await boardJson(page);
  assert.equal(data.items.length, 2);
  assert.equal(data.items.find((p) => p.type === 'shelf').items.length, 0);
});

await test('shelf items saved by the old app can be put back on the board', async (newPage) => {
  const page = await newPage();
  await register(page);
  const ids = await page.evaluate(async () => {
    const t = localStorage.getItem('authToken');
    const h = { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' };
    const html = '<div class="panel checklist" id="checklist-old-1" style="left: 50px; top: 60px; width: 400px; height: 300px;"><div class="handle"></div><input type="text" class="panel-title" value="Old checklist"><ul class="todo-list"><li class="todo-item" id="todo-1"><div class="todo-content completed"><input type="checkbox" class="todo-checkbox" checked=""><span class="editable">Done item</span><div class="due-by"></div></div><ul class="subtasks"></ul></li></ul></div>';
    const board = {
      boardTitle: 'Old shelf',
      settings: {},
      items: [{ id: 'shelf-old', type: 'shelf', title: 'Old shelf', items: [{ kind: 'panel', title: 'Old checklist', panel: { id: 'checklist-old-1', type: 'checklist', title: 'Old checklist', html } }], layoutDesktop: { left: 20, top: 20, width: 300, height: 400, zIndex: 1 } }],
    };
    const r = await fetch('/board.php', { method: 'POST', headers: h, body: JSON.stringify(board) });
    return r.json();
  });
  await page.goto(`${APP}?board=${ids.boardId}`);
  await saved(page);
  await page.getByTitle('Put on the board').click();
  await page.getByText('Done item').waitFor();
  assert.equal(await page.locator('.panel input[type=checkbox]').first().isChecked(), true);
  await saved(page);
});

await test('a save from the old app makes the new app reload the board', async (newPage) => {
  const page = await newPage();
  await register(page);
  // Only boards not yet upgraded can still be saved by the old app.
  const created = await api(page, 'POST', '/board.php', { boardTitle: 'Old format', settings: {}, items: [] });
  await page.goto(`${APP}?board=${created.body.boardId}`);
  await saved(page);
  await addPanel(page, 'Checklist');
  await saved(page);
  await page.evaluate(async () => {
    const id = new URL(location.href).searchParams.get('board');
    const t = localStorage.getItem('authToken');
    const h = { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' };
    const r = await fetch(`/board.php?id=${id}`, { headers: h });
    const board = await r.json();
    board.items.push({ id: 'note-from-old-app', type: 'note', title: 'Old app note', content: '<p>hi</p>', layoutDesktop: { left: 600, top: 100, width: 300, height: 200, zIndex: 9 } });
    await fetch(`/board.php?id=${id}`, { method: 'PUT', headers: h, body: JSON.stringify(board) });
  });
  await catchUp(page);
  await page.locator('.panel-title[value="Old app note"]').waitFor({ timeout: 5000 });
});

await test('zoom, fit and edge markers reach panels off screen', async (newPage) => {
  const page = await newPage({ viewport: { width: 1000, height: 700 } });
  await register(page);
  const far = await addPanel(page, 'Note');
  await far.locator('.panel-title').fill('Far away');
  await far.locator('.panel-title').press('Enter');
  await page.evaluate(() => {
    // Pan away so the panel is off to the left.
    const k = Object.keys(localStorage).find((x) => x.startsWith('draggle.view.'));
    const v = JSON.parse(localStorage.getItem(k));
    localStorage.setItem(k, JSON.stringify({ ...v, zoom: 1, panX: 3000, panY: 0 }));
  });
  await saved(page);
  await page.reload();
  await saved(page);
  await page.locator('.edge-left').waitFor();
  await page.locator('.edge-left').click();
  assert.ok(await page.locator('.panel').first().isVisible());
  assert.equal(await page.locator('.edge-left').count(), 0);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  assert.equal(await page.getByTestId('zoom-level').innerText(), '120%');
  await page.getByRole('button', { name: 'Fit' }).click();
  const z = await page.getByTestId('zoom-level').innerText();
  assert.ok(Number(z.replace('%', '')) <= 100);
});

await test('public boards are view-only for other people', async (newPage) => {
  const owner = await newPage();
  await register(owner);
  const list = await addPanel(owner, 'List');
  await addTodo(list, 'Owner item');
  await saved(owner);
  const boardUrl = owner.url();
  await owner.getByTestId('main-menu').click();
  await owner.getByRole('button', { name: 'Board settings' }).click();
  await owner.getByLabel('Anyone with the link can view').check();
  await owner.getByRole('button', { name: 'Done' }).click();
  await saved(owner);
  const other = await newPage();
  await register(other);
  await other.goto(boardUrl);
  await other.getByText('Owner item').waitFor();
  await other.getByTestId('sync-status').filter({ hasText: 'View only' }).waitFor();
  assert.equal(await other.getByPlaceholder(/Add new/).count(), 0);
});

await test('archive a panel, then restore it from the archive', async (newPage) => {
  const page = await newPage();
  await register(page);
  const list = await addPanel(page, 'List');
  await addTodo(list, 'Keep me safe');
  await saved(page);
  page.on('dialog', (d) => d.accept());
  await list.getByLabel('Panel menu').click();
  await page.getByRole('button', { name: 'Archive panel' }).click();
  await saved(page);
  assert.equal(await page.getByText('Keep me safe').count(), 0);
  await page.getByTestId('main-menu').click();
  await page.getByTestId('open-archive').click();
  await page.getByRole('button', { name: 'Restore here' }).first().click();
  await page.getByRole('button', { name: 'Close' }).click();
  await saved(page);
  await page.getByText('Keep me safe').waitFor();
  await page.reload();
  await saved(page);
  await page.getByText('Keep me safe').waitFor();
  const data = await boardJson(page);
  assert.equal((data.items || []).filter((p) => p.type === 'list').length, 1);
});

await test('save a panel as a template and add it again', async (newPage) => {
  const page = await newPage();
  await register(page);
  const list = await addPanel(page, 'List');
  await addTodo(list, 'Template item');
  await saved(page);
  page.on('dialog', (d) => (d.type() === 'prompt' ? d.accept('My template') : d.accept()));
  await list.getByLabel('Panel menu').click();
  await page.getByRole('button', { name: 'Save as template' }).click();
  await page.getByText('as a template').waitFor();
  await page.getByRole('button', { name: '+ Panel' }).click();
  await page.getByRole('button', { name: 'From a template…' }).click();
  await page.getByRole('button', { name: /My template/ }).click();
  await saved(page);
  assert.equal(await page.getByText('Template item').count(), 2);
  const data = await boardJson(page);
  const lists = (data.items || []).filter((p) => p.type === 'list');
  assert.equal(lists.length, 2);
  assert.notEqual(lists[0].todos[0].id, lists[1].todos[0].id);
});

await test('search finds panels on this board and other boards', async (newPage) => {
  const page = await newPage();
  await register(page);
  const list = await addPanel(page, 'List');
  await addTodo(list, 'Needle on first board');
  await saved(page);
  page.on('dialog', (d) => (d.type() === 'prompt' ? d.accept('Second board') : d.accept()));
  await page.getByTestId('board-picker').click();
  await page.getByRole('button', { name: '+ New board' }).click();
  await page.getByTestId('board-picker').filter({ hasText: 'Second board' }).waitFor();
  await saved(page);
  await page.keyboard.press('Control+k');
  await page.getByTestId('search-input').fill('needle');
  await page.locator('.result').filter({ hasText: 'Needle on first board' }).click();
  await saved(page);
  await page.getByText('Needle on first board').waitFor();
});

await test('panels move only by the grip, and can overlap without jumping', async (newPage) => {
  const page = await newPage();
  await register(page);
  const a = await addPanel(page, 'Note');
  const b = await addPanel(page, 'Note');
  await saved(page);
  const before = await boardJson(page);
  const id = before.items[1].id;
  const start = before.items[1].layoutDesktop;
  // Dragging the title does not move the panel.
  const title = b.locator('.panel-title');
  let box = await title.boundingBox();
  await page.mouse.move(box.x + 40, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + 240, box.y + 108, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.press('Escape');
  // Drag by the grip so it overlaps the first panel by an awkward amount.
  box = await b.locator('.grip').boundingBox();
  await page.mouse.move(box.x + 4, box.y + 4);
  await page.mouse.down();
  await page.mouse.move(box.x + 4 - 23, box.y + 4 - 17, { steps: 8 });
  await page.mouse.up();
  await saved(page);
  const after = (await boardJson(page)).items.find((p) => p.id === id).layoutDesktop;
  const zoom = Number((await page.getByTestId('zoom-level').innerText()).replace('%', '')) / 100;
  assert.ok(Math.abs(after.left - (start.left - 23 / zoom)) <= 1 && Math.abs(after.top - (start.top - 17 / zoom)) <= 1, `no snap: ${JSON.stringify({ start, after })}`);
  void a;
});

await test('a note opens full screen and edits there are saved', async (newPage) => {
  const page = await newPage();
  await register(page);
  const note = await addPanel(page, 'Note');
  await note.hover();
  await note.getByLabel('Open full screen').click();
  const focus = page.locator('.focus-panel');
  await focus.waitFor();
  await focus.locator('.note-text').click();
  await page.keyboard.type('Written full screen');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.focus-panel').count(), 0);
  await saved(page);
  await note.getByText('Written full screen').waitFor();
  await page.reload();
  await saved(page);
  await page.getByText('Written full screen').waitFor();
});

await test('a date box opened from a row is not covered by the row buttons', async (newPage) => {
  const page = await newPage();
  await register(page);
  const list = await addPanel(page, 'List');
  await addTodo(list, 'Dated item');
  const row = list.locator('li.todo').first();
  await row.hover();
  await row.getByTitle('Add a date').click();
  const input = row.locator('.date-input');
  await input.waitFor();
  const box = await input.boundingBox();
  assert.ok(box.width >= 110, `date box is ${box.width}px wide`);
  const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className, { x: box.x + box.width - 8, y: box.y + box.height / 2 });
  assert.match(String(hit), /date-input/);
});

async function api(page, method, url, body) {
  return page.evaluate(
    async ({ method, url, body }) => {
      const t = localStorage.getItem('authToken');
      const r = await fetch(url, { method, headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    { method, url, body },
  );
}

async function pngFile(page, w = 64, h = 48) {
  const b64 = await page.evaluate(({ w, h }) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = '#c0392b';
    g.fillRect(0, 0, w, h);
    return c.toDataURL('image/png').split(',')[1];
  }, { w, h });
  return { name: 'test.png', mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') };
}

await test('an image can be uploaded into an Image panel, and bad uploads are refused', async (newPage) => {
  const page = await newPage();
  await register(page);
  const panel = await addPanel(page, 'Image');
  const chooser = page.waitForEvent('filechooser');
  await panel.getByRole('button', { name: /Upload an image/ }).click();
  await (await chooser).setFiles(await pngFile(page));
  const img = panel.locator('.image-frame img');
  await img.waitFor();
  const src = await img.getAttribute('src');
  assert.match(src, /^\/upload\.php\?f=[a-f0-9]{32}\.webp$/);
  assert.ok(await img.evaluate((el) => el.complete && el.naturalWidth === 64), 'uploaded image loads at full size');
  await saved(page);
  await page.reload();
  await saved(page);
  assert.equal(await page.locator('.image-frame img').getAttribute('src'), src);
  // The server checks the content and who is asking.
  const r = await page.evaluate(async () => {
    const send = async (blob, name, auth) => {
      const f = new FormData();
      f.append('file', blob, name);
      const res = await fetch('/upload.php', { method: 'POST', body: f, headers: auth ? { Authorization: `Bearer ${localStorage.getItem('authToken')}` } : {} });
      return res.status;
    };
    const svg = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], { type: 'image/svg+xml' });
    const fake = new Blob(['<?php echo 1;'], { type: 'image/png' });
    const served = await fetch(new URL(document.querySelector('.image-frame img').src));
    return {
      svg: await send(svg, 'x.svg', true),
      fake: await send(fake, 'x.png', true),
      anon: await send(fake, 'x.png', false),
      bad: (await fetch('/upload.php?f=../config.php')).status,
      type: served.headers.get('content-type'),
      nosniff: served.headers.get('x-content-type-options'),
    };
  });
  assert.deepEqual(r, { svg: 415, fake: 415, anon: 401, bad: 404, type: 'image/webp', nosniff: 'nosniff' });
});

await test('a Video panel plays YouTube links only when asked, and keeps them after a reload', async (newPage) => {
  const page = await newPage();
  // YouTube itself is never contacted in tests.
  await page.route(/youtube|ytimg/, (r) => r.fulfill({ status: 204, body: '' }));
  await register(page);
  const panel = await addPanel(page, 'Video');
  await panel.getByTestId('video-url').fill('https://vimeo.com/123');
  await panel.getByRole('button', { name: 'Add the video', exact: true }).click();
  await page.getByText('doesn’t look like a YouTube link').waitFor();
  await panel.getByTestId('video-url').fill('https://youtu.be/dQw4w9WgXcQ?t=95');
  await panel.getByRole('button', { name: 'Add the video', exact: true }).click();
  await panel.getByTestId('video-url').fill('https://www.youtube.com/watch?v=aqz-KE-bpKQ');
  await panel.getByRole('button', { name: 'Add the video', exact: true }).click();
  // The newest video is shown, as a poster: no player until play is pressed.
  assert.equal(await panel.locator('iframe').count(), 0);
  assert.equal(await panel.locator('.video-thumb').getAttribute('src'), 'https://i.ytimg.com/vi/aqz-KE-bpKQ/hqdefault.jpg');
  // Hovering the thumbnail must not move or tile it.
  const before = await panel.locator('.video-thumb').boundingBox();
  await panel.getByTestId('video-play').hover();
  assert.deepEqual(await panel.locator('.video-thumb').boundingBox(), before);
  assert.equal(await panel.getByTestId('video-play').evaluate((el) => getComputedStyle(el).backgroundImage), 'none');
  // Two short rows fit, so the list has no scroll bar.
  assert.ok(await panel.locator('.video-list').evaluate((el) => el.scrollHeight <= el.clientHeight), 'video list does not scroll');
  await panel.locator('.video-pick').first().click();
  await panel.getByTestId('video-play').click();
  assert.equal(await panel.locator('iframe').getAttribute('src'), 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=95&autoplay=1&rel=0&playsinline=1');
  await saved(page);
  const json = await boardJson(page);
  const stored = json.items.find((p) => p.type === 'video');
  assert.deepEqual(stored.videos.map((v) => v.url), ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=95s', 'https://www.youtube.com/watch?v=aqz-KE-bpKQ']);
  await page.reload();
  await page.locator('.video-pick').nth(1).waitFor();
  assert.equal(await page.locator('.panel iframe').count(), 0);
});

await test('Area panels sit behind other panels and are locked unless "Edit areas" is on', async (newPage) => {
  const page = await newPage();
  await register(page);
  const list = await addPanel(page, 'List');
  await addTodo(list, 'On top of the area');
  await page.getByRole('button', { name: '+ Panel' }).click();
  await page.locator('.tb-menu').getByRole('button', { name: 'Area', exact: true }).click();
  // A new area opens for editing.
  await page.getByText('Editing areas').waitFor();
  const editing = page.locator('.panel-area');
  await editing.waitFor();
  await editing.getByLabel('Panel title').fill('Planning zone');
  await editing.getByLabel('Panel title').press('Enter');
  // Move the area so it sits under the list.
  const lb = await list.boundingBox();
  const grip = editing.locator('.grip');
  const gb = await grip.boundingBox();
  await page.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2);
  await page.mouse.down();
  await page.mouse.move(lb.x - 20, lb.y - 30, { steps: 8 });
  await page.mouse.up();
  await saved(page);
  await page.getByTestId('lock-areas').click();
  const area = page.locator('.area');
  await area.waitFor();
  await area.getByText('Planning zone').waitFor();
  assert.equal(await page.locator('.area .grip, .area button').count(), 0, 'a locked area has no grip or buttons');
  // The list is drawn above the area, and clicks on the area reach the board.
  const ab = await area.boundingBox();
  const lb2 = await list.boundingBox();
  const onList = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.panel-list, .panel-checklist, .panel'), { x: lb2.x + lb2.width / 2, y: lb2.y + lb2.height / 2 });
  assert.ok(onList, 'the list is on top of the area');
  const free = { x: ab.x + ab.width - 15, y: ab.y + ab.height - 15 };
  const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className, free);
  assert.match(String(hit), /world|viewport/);
  // The area is in the board after a reload, still locked, and the board
  // right-hand menu can unlock it.
  await page.reload();
  await saved(page);
  await page.locator('.area').getByText('Planning zone').waitFor();
  await page.getByTestId('main-menu').click();
  await page.getByTestId('edit-areas').click();
  await page.locator('.panel-area .grip').waitFor();
});

await test('an old-style panel restored from the archive is converted', async (newPage) => {
  const page = await newPage();
  await register(page);
  const items = [{ id: 'c9', type: 'checklist', title: 'Old list', todos: [{ id: 'x', text: 'Archived item', checked: false, subtasks: [] }], layoutDesktop: { left: 20, top: 80, width: 300, height: 200, zIndex: 1 } }];
  const created = await api(page, 'POST', '/board.php', { boardTitle: 'B', settings: { format: 2 }, items });
  const boardId = created.body.boardId;
  // An old-shape panel in the archive (archived before the upgrade).
  await api(page, 'POST', `/sync.php?board=${boardId}`, { ops: [{ opId: `arch-${Date.now()}`, type: 'archive_panel', panelId: 'c9' }] });
  await page.goto(`${APP}?board=${boardId}`);
  await saved(page);
  await page.getByTestId('main-menu').click();
  await page.getByTestId('open-archive').click();
  await page.getByRole('button', { name: 'Restore here' }).first().click();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByText('Archived item').waitFor();
  await saved(page);
  await page.waitForTimeout(500);
  await saved(page);
  const data = await boardJson(page);
  const p = data.items.find((x) => x.id === 'c9');
  assert.equal(p.type, 'list');
  assert.equal(p.style, 'checklist');
});

await test('on a phone, tapping outside a toolbar menu closes it without opening what is underneath', async (newPage) => {
  const page = await newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await register(page);
  await page.getByRole('button', { name: 'New panel' }).click();
  await page.getByRole('button', { name: 'Note', exact: true }).click();
  await page.getByRole('button', { name: 'Back' }).click();
  const item = page.locator('.mobile-item').first();
  await item.waitFor();
  await page.getByTestId('main-menu').tap();
  await page.getByRole('button', { name: 'Sign out' }).waitFor();
  const box = await item.boundingBox();
  await page.touchscreen.tap(box.x + 20, box.y + box.height - 10);
  await page.getByRole('button', { name: 'Sign out' }).waitFor({ state: 'detached' });
  assert.equal(await page.getByRole('button', { name: 'Back' }).count(), 0, 'the tap that closed the menu also opened a panel');
  // Nothing on the phone layout is wider than the screen (that makes iOS zoom out).
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
});

await test('an encrypted panel is stored as ciphertext and needs the passphrase after a reload', async (newPage) => {
  const page = await newPage();
  const email = await register(page);
  const list = await addPanel(page, 'List');
  await addTodo(list, 'Top secret item');
  await saved(page);
  await list.getByLabel('Panel menu').click();
  await page.getByRole('button', { name: 'Encrypt contents…' }).click();
  await page.getByLabel('New passphrase').fill('horse battery');
  await page.getByLabel('Repeat passphrase').fill('horse battery');
  await page.getByRole('button', { name: 'Encrypt', exact: true }).click();
  await page.getByText(/Encrypted "/).waitFor();
  // Still readable and editable in this tab.
  await page.getByText('Top secret item').waitFor();
  await addTodo(list, 'Second secret');
  await page.getByText('Second secret').waitFor();
  await saved(page);
  await page.waitForTimeout(300);
  await saved(page);
  let data = await boardJson(page);
  let json = JSON.stringify(data.items[0]);
  assert.ok(data.items[0].enc?.ct, 'panel has ciphertext');
  assert.ok(!/secret/i.test(json), 'no plaintext on the server');
  assert.equal(data.items[0].todos, undefined);

  // After a reload the content is locked.
  await page.reload();
  await saved(page);
  await page.getByTestId('encrypted-overlay').waitFor();
  assert.equal(await page.getByText('Top secret item').count(), 0);
  await page.getByLabel('Passphrase').fill('wrong passphrase');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await page.getByText('Wrong passphrase').waitFor();
  await page.getByLabel('Passphrase').fill('horse battery');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await page.getByText('Second secret').waitFor();
  await page.getByText('Top secret item').waitFor();

  // Edits after unlocking stay encrypted, and other devices see them once unlocked.
  await page.locator('.panel').first().locator('input[type=checkbox]').first().check();
  await saved(page);
  await page.waitForTimeout(300);
  await saved(page);
  data = await boardJson(page);
  json = JSON.stringify(data.items[0]);
  assert.ok(!/secret/i.test(json));
  const other = await newPage();
  await login(other, email);
  await other.getByTestId('encrypted-overlay').waitFor();
  await other.getByLabel('Passphrase').fill('horse battery');
  await other.getByRole('button', { name: 'Unlock' }).click();
  await other.getByText('Second secret').waitFor();
  assert.equal(await other.locator('.panel input[type=checkbox]').first().isChecked(), true);

  // Removing encryption puts the content back in the clear, and a second
  // panel uses the same passphrase without asking again.
  await other.locator('.panel', { hasText: 'Second secret' }).getByLabel('Panel menu').click();
  other.once('dialog', (d) => d.accept());
  await other.getByRole('button', { name: 'Remove encryption' }).click();
  await other.getByText('Encryption removed.').waitFor();
  const note = await addPanel(other, 'Note');
  await note.getByLabel('Panel menu').click();
  await other.getByRole('button', { name: 'Encrypt contents…' }).click();
  await other.getByText('already unlocked').waitFor();
  await other.getByRole('button', { name: 'Encrypt', exact: true }).click();
  await other.getByText(/Encrypted "/).first().waitFor();
  await saved(other);
  await other.waitForTimeout(300);
  await saved(other);
  data = await boardJson(other);
  const list2 = data.items.find((x) => x.type === 'list');
  const note2 = data.items.find((x) => x.type === 'note');
  assert.equal(list2.enc, undefined);
  assert.equal(list2.todos.length, 2);
  assert.ok(note2.enc?.ct);
});

await test('typing in an encrypted note then reloading at once keeps the text', async (newPage) => {
  const page = await newPage();
  await register(page);
  const note = await addPanel(page, 'Note');
  await saved(page);
  await note.getByLabel('Panel menu').click();
  await page.getByRole('button', { name: 'Encrypt contents…' }).click();
  await page.getByLabel('New passphrase').fill('horse battery');
  await page.getByLabel('Repeat passphrase').fill('horse battery');
  await page.getByRole('button', { name: 'Encrypt', exact: true }).click();
  await saved(page);
  await note.locator('.note-text').click();
  await page.keyboard.type('Encrypted then reloaded');
  await page.reload();
  await saved(page);
  await page.getByLabel('Passphrase').fill('horse battery');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await page.getByText('Encrypted then reloaded').waitFor({ timeout: 8000 });
});

await test('an encrypted panel on a phone shows as locked until unlocked', async (newPage) => {
  const page = await newPage();
  const email = await register(page);
  const list = await addPanel(page, 'List');
  await addTodo(list, 'Phone secret');
  await list.getByLabel('Panel menu').click();
  await page.getByRole('button', { name: 'Encrypt contents…' }).click();
  await page.getByLabel('New passphrase').fill('horse battery');
  await page.getByLabel('Repeat passphrase').fill('horse battery');
  await page.getByRole('button', { name: 'Encrypt', exact: true }).click();
  await saved(page);
  await page.waitForTimeout(300);
  await saved(page);
  const phone = await newPage({ viewport: { width: 390, height: 800 } });
  await login(phone, email);
  await phone.getByText(/encrypted/).first().click();
  await phone.getByLabel('Passphrase').fill('horse battery');
  await phone.getByRole('button', { name: 'Unlock' }).click();
  await phone.getByText('Phone secret').waitFor();
});

// AI writing. Needs the PHP server started with AI_SECRET set and
// AI_GOOGLE_BASE / AI_XAI_BASE pointing at a fake provider that accepts the
// keys "test-google-key" and "test-xai-key" (see e2e/fake-ai.mjs), so it
// only runs with E2E_AI=1.
if (process.env.E2E_AI) {
  const fs = await import('fs');
  const lastSent = () => JSON.parse(fs.readFileSync(process.env.AI_FAKE_LOG || '/tmp/fakeai/last.json', 'utf8'));

  await test('AI keys are checked, saved without being shown again, and pick a writing model', async (newPage) => {
    const page = await newPage();
    await register(page);
    await page.getByTestId('main-menu').click();
    await page.getByTestId('open-ai-settings').click();
    const google = page.getByTestId('ai-provider-google');
    await google.getByLabel(/API key/).fill('wrong-key');
    await google.getByRole('button', { name: 'Save' }).click();
    await page.locator('.ai-settings .error').filter({ hasText: 'did not accept' }).waitFor();
    await google.getByLabel(/API key/).fill('test-google-key');
    await google.getByRole('button', { name: 'Save' }).click();
    await google.getByText('Key saved, ends in -key').waitFor();
    const options = await page.getByTestId('ai-writing-model').locator('option').allTextContents();
    assert.deepEqual(options, ['Gemini 9.9 Pro', 'Gemini 9.9 Flash']);
    assert.equal(await page.getByTestId('ai-writing-model').inputValue(), 'google:gemini-9.9-flash');
    const status = await api(page, 'GET', '/ai.php?action=status');
    assert.ok(!JSON.stringify(status.body).includes('test-google-key'), 'the key never comes back');
  });

  await test('Write with AI fills a list from the board brief and chosen panels, with undo', async (newPage) => {
    const page = await newPage();
    await register(page);
    await api(page, 'POST', '/ai.php?action=save_key', { provider: 'google', key: 'test-google-key' });
    await page.reload();
    await saved(page);
    await page.getByTestId('main-menu').click();
    await page.getByRole('button', { name: 'Board settings' }).click();
    await page.getByTestId('ai-brief').fill('Goal: run a half marathon in May.');
    await page.getByRole('button', { name: 'Done' }).click();
    const note = await addPanel(page, 'Note');
    await note.locator('.panel-title').fill('Fitness notes');
    await note.locator('.panel-title').press('Enter');
    await note.locator('.ProseMirror').click();
    await page.keyboard.type('Knee is sore after hills.');
    await saved(page);
    const list = await addPanel(page, 'List');
    await addTodo(list, 'Old item');
    await saved(page);
    await list.getByLabel('Panel menu').click();
    await page.getByRole('button', { name: 'Write with AI…' }).click();
    const dlg = page.getByTestId('ai-generate');
    await dlg.getByRole('button', { name: /Other panels on this board/ }).click();
    await dlg.getByLabel('Fitness notes').check();
    await dlg.getByTestId('ai-prompt').fill('A week of training');
    await dlg.getByTestId('ai-run').click();
    await dlg.getByTestId('ai-preview').getByText('Run 5k (brief seen)').waitFor();
    const sent = lastSent();
    const text = sent.contents[0].parts[0].text;
    assert.ok(text.includes('half marathon') && text.includes('Knee is sore') && text.includes('Old item') && text.includes('A week of training'));
    await dlg.getByTestId('ai-replace').click();
    await list.getByText('Run 5k (brief seen)').waitFor();
    await list.getByText('Rest <b>day</b>').waitFor(); // model text is shown as text, not HTML
    assert.equal(await list.getByText('Old item').count(), 0);
    await page.locator('.notice').getByText('Undo').click();
    await list.getByText('Old item').waitFor();
    await saved(page);
    await page.reload();
    await saved(page);
    await page.locator('.panel').filter({ hasText: 'Old item' }).waitFor();
  });

  await test('Write with AI can put a Grok note in a new panel, cleaned of unsafe HTML', async (newPage) => {
    const page = await newPage();
    await register(page);
    await api(page, 'POST', '/ai.php?action=save_key', { provider: 'xai', key: 'test-xai-key' });
    await page.reload();
    await saved(page);
    const note = await addPanel(page, 'Note');
    await note.getByLabel('Panel menu').click();
    await page.getByRole('button', { name: 'Write with AI…' }).click();
    const dlg = page.getByTestId('ai-generate');
    await dlg.getByText(/grok-4\.3/).waitFor();
    await dlg.getByTestId('ai-prompt').fill('Chapter one');
    await dlg.getByTestId('ai-run').click();
    await dlg.getByTestId('ai-preview').getByText('The storm came').waitFor();
    assert.equal(lastSent().model, 'grok-4.3');
    await dlg.getByTestId('ai-new').click();
    const created = page.locator('.panel').filter({ hasText: 'The storm came' });
    await created.waitFor();
    assert.equal(await created.locator('.panel-title').inputValue(), 'Chapter draft');
    assert.equal(await created.locator('h2').textContent(), 'Storm');
    assert.equal(await page.locator('.panel script, .panel img').count(), 0);
    await saved(page);
    const board = await boardJson(page);
    const items = board.items || board.panels || [];
    assert.ok(items.some((p) => p.type === 'note' && JSON.stringify(p.doc).includes('The storm came')));
  });

  await test('Continue writes on from the cursor in a note, with undo', async (newPage) => {
    const page = await newPage();
    await register(page);
    await api(page, 'POST', '/ai.php?action=save_key', { provider: 'google', key: 'test-google-key' });
    await page.reload();
    await saved(page);
    const note = await addPanel(page, 'Note');
    await note.locator('.ProseMirror').click();
    await page.keyboard.type('Once upon a time.');
    await note.getByTitle(/AI: continue/).click();
    const dlg = page.getByTestId('ai-note');
    await dlg.getByRole('heading', { name: 'Continue writing' }).waitFor();
    await dlg.getByTestId('ai-run').click();
    await dlg.getByTestId('ai-preview').getByText('NEXT PART after "Once upon a time."').waitFor();
    await dlg.getByTestId('ai-accept').click();
    await note.getByText('NEXT PART after').waitFor();
    await page.waitForTimeout(1200); // the note saves after a short pause
    await saved(page);
    const board = await boardJson(page);
    assert.ok(JSON.stringify(board).includes('NEXT PART after'));
    await page.locator('.notice').getByText('Undo').click();
    await page.waitForFunction(() => !document.querySelector('.ProseMirror')?.textContent?.includes('NEXT PART'));
  });

  await test('Rewrite replaces only the selected text in a note', async (newPage) => {
    const page = await newPage();
    await register(page);
    await api(page, 'POST', '/ai.php?action=save_key', { provider: 'xai', key: 'test-xai-key' });
    await page.reload();
    await saved(page);
    const note = await addPanel(page, 'Note');
    await note.locator('.ProseMirror').click();
    await page.keyboard.type('Keep this.');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Change this.');
    await note.locator('.ProseMirror p').nth(1).click({ clickCount: 3 });
    await note.getByTitle(/AI: continue/).click();
    const dlg = page.getByTestId('ai-note');
    await dlg.getByTestId('ai-selection').getByText('Change this.').waitFor();
    await dlg.getByRole('button', { name: 'Tighter' }).click();
    await dlg.getByTestId('ai-preview').getByText('REWRITTEN Change this.').waitFor();
    const sent = lastSent();
    assert.ok(sent.messages[1].content.includes('<request>\nTighter'));
    await dlg.getByTestId('ai-accept').click();
    await note.getByText('REWRITTEN Change this.').waitFor();
    const paras = await note.locator('.ProseMirror p').allTextContents();
    assert.deepEqual(paras.filter(Boolean), ['Keep this.', 'REWRITTEN Change this.']);
    await saved(page);
  });

  await test('Generate image puts an AI image in an Image panel, and can edit it', async (newPage) => {
    const page = await newPage();
    await register(page);
    await api(page, 'POST', '/ai.php?action=save_key', { provider: 'google', key: 'test-google-key' });
    const status = await api(page, 'GET', '/ai.php?action=status');
    assert.equal(status.body.image, 'google:gemini-9.9-flash-image');
    await page.reload();
    await saved(page);
    const panel = await addPanel(page, 'Image');
    await panel.getByTestId('image-ai').click();
    let dlg = page.getByTestId('ai-image');
    await dlg.getByTestId('ai-prompt').fill('A harbour in a storm');
    await dlg.getByTestId('ai-aspect').selectOption('16:9');
    await dlg.getByTestId('ai-run').click();
    await dlg.getByTestId('ai-preview').locator('img').waitFor();
    assert.equal(lastSent().generationConfig.imageConfig.aspectRatio, '16:9');
    await dlg.getByTestId('ai-use-image').click();
    await panel.locator('.image-frame img[src*="/upload.php?f="]').waitFor();
    await saved(page);
    await panel.getByLabel('Panel menu').click();
    await page.getByRole('button', { name: 'Generate image with AI…' }).click();
    dlg = page.getByTestId('ai-image');
    await dlg.getByTestId('ai-edit-current').check();
    await dlg.getByTestId('ai-prompt').fill('Make it night');
    await dlg.getByTestId('ai-run').click();
    await dlg.getByTestId('ai-preview').locator('img').waitFor();
    const parts = lastSent().contents[0].parts;
    assert.ok(parts.some((p) => p.inlineData && p.inlineData.mimeType === 'image/jpeg' && p.inlineData.data.length > 100), 'the current image is sent');
  });

  await test('Build a widget with AI: it runs sandboxed with no network, saves its data and syncs it', async (newPage) => {
    const page = await newPage();
    const email = await register(page);
    await api(page, 'POST', '/ai.php?action=save_key', { provider: 'google', key: 'test-google-key' });
    await page.reload();
    await saved(page);
    const panel = await addPanel(page, 'Widget');
    await panel.getByTestId('widget-build-ai').click();
    const dlg = page.getByTestId('ai-widget');
    await dlg.getByTestId('ai-prompt').fill('A click counter');
    await dlg.getByTestId('ai-run').click();
    const preview = dlg.getByTestId('ai-preview').frameLocator('iframe');
    await preview.getByText('Count: 0').waitFor({ timeout: 30000 });
    const sent = lastSent();
    assert.ok(sent.systemInstruction.parts[0].text.includes('draggle.save'));
    assert.ok(!sent.contents[0].parts[0].text.includes('<current_widget>'));
    await dlg.getByTestId('ai-use-widget').click();
    assert.equal(await panel.locator('.panel-title').inputValue(), 'Click counter');
    const frame = panel.frameLocator('iframe');
    await frame.getByText('net: blocked').waitFor();
    await frame.getByText('parent: blocked').waitFor();
    await frame.getByText('theme:dark').waitFor();
    await frame.getByText('edit:true').waitFor();
    await frame.getByRole('button', { name: /Count/ }).click();
    await frame.getByRole('button', { name: /Count/ }).click();
    await frame.getByText('Count: 2').waitFor();
    await page.waitForTimeout(700);
    await saved(page);
    const board = await boardJson(page);
    const w = (board.items || []).find((p) => p.type === 'widget');
    assert.deepEqual(w.widgetData, { count: 2 });
    assert.ok(w.widgetHtml.startsWith('<!DOCTYPE html>') && w.widgetHtml.endsWith('</html>'), 'fences and chatter are stripped');

    // A second device sees the count change without reloading.
    const other = await newPage();
    await login(other, email);
    const otherFrame = other.locator('.panel-widget').frameLocator('iframe');
    await otherFrame.getByText('Count: 2').waitFor();
    await frame.getByRole('button', { name: /Count/ }).click();
    await page.waitForTimeout(700);
    await saved(page);
    await catchUp(other);
    await otherFrame.getByText('Count: 3').waitFor();

    // Change with AI sends the current widget and its data, and keeps the data.
    await panel.getByLabel('Panel menu').click();
    await page.getByRole('button', { name: 'Change widget with AI…' }).click();
    const dlg2 = page.getByTestId('ai-widget');
    await dlg2.getByTestId('ai-prompt').fill('Add a reset button');
    await dlg2.getByTestId('ai-run').click();
    await dlg2.getByTestId('ai-preview').frameLocator('iframe').getByText('Count: 3').waitFor({ timeout: 30000 });
    const text = lastSent().contents[0].parts[0].text;
    assert.ok(text.includes('<current_widget>') && text.includes('<current_data>\n{"count":3}'));
    await dlg2.getByTestId('ai-use-widget').click();
    await frame.getByText('Count: 3').waitFor();
    await page.locator('.notice').filter({ hasText: 'Widget updated' }).getByText('Undo').click();
    await saved(page);
  });

  await test('A widget keeps building with the app closed, and another device can pick it up', async (newPage) => {
    const page = await newPage();
    const email = await register(page);
    await api(page, 'POST', '/ai.php?action=save_key', { provider: 'google', key: 'test-google-key' });
    await page.reload();
    await saved(page);
    const panel = await addPanel(page, 'Widget');
    await panel.getByTestId('widget-build-ai').click();
    await page.getByTestId('ai-prompt').fill('A SLOW click counter');
    await page.getByTestId('ai-run').click();
    await page.getByTestId('widget-building').getByText('Building…').waitFor();
    await saved(page);
    await page.context().close();

    const phone = await newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await login(phone, email);
    await phone.locator('.mobile-item').getByText('Building…').waitFor();
    await phone.locator('.mobile-item').getByText('Ready to review').waitFor({ timeout: 25000 });
    await phone.locator('.notice').getByRole('button', { name: 'Review' }).click();
    const dlg = phone.getByTestId('ai-widget');
    assert.equal(await dlg.getByTestId('ai-prompt').inputValue(), 'A SLOW click counter');
    await dlg.getByTestId('ai-preview').frameLocator('iframe').getByText('Count: 0').waitFor();
    // Deciding later keeps the result, also after a reload.
    await dlg.getByTestId('widget-dialog-close').click();
    await phone.reload();
    await phone.locator('.mobile-item').click();
    await phone.getByTestId('widget-job-open').click();
    await phone.getByTestId('ai-use-widget').click();
    await phone.locator('.mobile-panel').frameLocator('iframe').getByText('Count: 0').waitFor();
    await saved(phone);
    await phone.waitForFunction(() => !document.querySelector('[data-testid=widget-job]'));
    assert.deepEqual((await api(phone, 'GET', '/ai.php?action=jobs')).body.jobs, []);
  });

  await test('A widget build can be stopped, and a failed one says why', async (newPage) => {
    const page = await newPage();
    await register(page);
    await api(page, 'POST', '/ai.php?action=save_key', { provider: 'google', key: 'test-google-key' });
    await page.reload();
    await saved(page);
    const panel = await addPanel(page, 'Widget');
    await panel.getByTestId('widget-build-ai').click();
    const dlg = page.getByTestId('ai-widget');
    await dlg.getByTestId('ai-prompt').fill('SLOW');
    await dlg.getByTestId('ai-run').click();
    const { boardId, panelId, id } = await page.waitForFunction(async () => {
      const r = await fetch('/ai.php?action=jobs', { headers: { Authorization: `Bearer ${localStorage.getItem('authToken')}` } });
      return (await r.json()).jobs[0];
    }).then((h) => h.jsonValue());
    const again = await api(page, 'POST', '/ai.php?action=widget_start', { boardId, panelId, prompt: 'x' });
    assert.equal(again.status, 409);
    // Someone else can't see or stop it.
    const other = await newPage();
    await register(other);
    assert.equal((await api(other, 'GET', `/ai.php?action=job&id=${id}`)).status, 404);
    await api(other, 'POST', '/ai.php?action=job_remove', { id });
    assert.equal((await api(page, 'GET', `/ai.php?action=job&id=${id}`)).body.job.status, 'running');

    await dlg.getByTestId('widget-stop').click();
    await dlg.getByTestId('widget-building').waitFor({ state: 'detached' });
    await dlg.getByTestId('ai-prompt').fill('BROKEN');
    await dlg.getByTestId('ai-run').click();
    await dlg.getByText('Model overloaded').waitFor({ timeout: 15000 });
    await dlg.getByTestId('widget-dialog-close').click();
    const bar = panel.getByTestId('widget-job');
    await bar.getByText('The build didn’t finish').waitFor();
    await bar.getByRole('button', { name: 'Dismiss' }).click();
    await panel.getByTestId('widget-build-ai').waitFor();
  });

  await test('Widgets can be pasted as HTML without AI and keep their data', async (newPage) => {
    const page = await newPage();
    await register(page);
    const panel = await addPanel(page, 'Widget');
    await panel.getByTestId('widget-paste').click();
    const code = page.getByTestId('widget-code');
    await code.locator('textarea').fill('<!doctype html><title>Hello box</title><div id="x">hi</div><script>document.getElementById("x").textContent = "Saved " + JSON.stringify(draggle.data); draggle.save({ a: 1 });</script>');
    await code.getByTestId('widget-code-save').click();
    await panel.frameLocator('iframe').getByText('Saved null').waitFor();
    assert.equal(await panel.locator('.panel-title').inputValue(), 'Hello box');
    await page.waitForTimeout(700);
    await saved(page);
    const board = await boardJson(page);
    assert.deepEqual((board.items || []).find((p) => p.type === 'widget').widgetData, { a: 1 });
    await page.reload();
    await saved(page);
    await page.locator('.panel-widget').frameLocator('iframe').getByText('Saved {"a":1}').waitFor();
  });

  await test('A widget linked to a table reads it live, and the AI is told its shape', async (newPage) => {
    const page = await newPage();
    const email = await register(page);
    await api(page, 'POST', '/ai.php?action=save_key', { provider: 'google', key: 'test-google-key' });
    await page.reload();
    await saved(page);
    await addPanel(page, 'Table');
    const table = page.locator('.panel-table');
    await table.locator('.panel-title').fill('Spending');
    await table.locator('.panel-title').press('Enter');
    const head = table.locator('th [contenteditable]').first();
    await head.click();
    await page.keyboard.type('Amount');
    const cell = table.locator('td [contenteditable]').first();
    await cell.click();
    await page.keyboard.type('£1,200');
    await page.keyboard.press('Tab');
    await page.waitForTimeout(800);
    await saved(page);
    await addPanel(page, 'Widget');
    const widget = page.locator('.panel-widget');
    await widget.getByTestId('widget-paste').click();
    await page.getByTestId('widget-code').locator('textarea').fill(
      '<title>Total</title><div id="t">none</div><script>function show(){var s=draggle.sources[0];document.getElementById("t").textContent=s&&s.type==="table"?"Total "+s.records.reduce(function(n,r){return n+(parseFloat(String(r.Amount||"").replace(/[^0-9.\\-]/g,""))||0)},0):"none"}show();draggle.onSources(show);</script>',
    );
    await page.getByTestId('widget-code-save').click();
    const frame = widget.frameLocator('iframe');
    await frame.getByText('none').waitFor();
    await widget.getByLabel('Panel menu').click();
    await page.getByRole('button', { name: 'Linked data…' }).click();
    await page.getByTestId('widget-link').getByLabel(/Spending/).check();
    await page.getByTestId('widget-link-save').click();
    await frame.getByText('Total 1200').waitFor();
    // Editing the table updates the widget without a reload.
    await cell.focus();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('1500');
    await page.keyboard.press('Tab');
    await frame.getByText('Total 1500').waitFor();
    await saved(page);
    // And on another device after it catches up.
    const other = await newPage();
    await login(other, email);
    const otherFrame = other.locator('.panel-widget').frameLocator('iframe');
    await otherFrame.getByText('Total 1500').waitFor();
    await cell.focus();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('99');
    await page.keyboard.press('Tab');
    await page.waitForTimeout(800);
    await saved(page);
    await catchUp(other);
    await otherFrame.getByText('Total 99').waitFor();
    // The AI gets the linked table's columns and a sample.
    await widget.getByLabel('Panel menu').click();
    await page.getByRole('button', { name: 'Change widget with AI…' }).click();
    const dlg = page.getByTestId('ai-widget');
    assert.ok(await dlg.getByTestId('widget-sources').getByLabel(/Spending/).isChecked());
    await dlg.getByTestId('ai-prompt').fill('Make it a bar chart');
    await dlg.getByTestId('ai-run').click();
    await dlg.getByTestId('ai-preview').waitFor({ timeout: 30000 });
    const text = lastSent().contents[0].parts[0].text;
    assert.ok(text.includes('<linked_data>') && text.includes('"columns":["Amount"') && /"amount":"99"/i.test(text), 'linked table shape sent');
  });
}

await test('on a phone, a shelf can be made and an open panel added to it, with undo', async (newPage) => {
  const desk = await newPage();
  const email = await register(desk);
  await addPanel(desk, 'Note');
  await saved(desk);
  const page = await newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await login(page, email);
  // A shelf can be made on the phone too.
  await page.getByRole('button', { name: 'New panel' }).click();
  await page.locator('.m-sheet').getByRole('button', { name: 'Shelf', exact: true }).click();
  await page.getByText('This shelf is empty.').waitFor();
  await page.getByRole('button', { name: 'Back' }).click();
  await page.locator('.mobile-item', { hasText: 'Note' }).first().click();
  await page.getByRole('button', { name: 'Add to shelf' }).click();
  await page.locator('.m-shelf-pick button').first().click();
  await page.getByTestId('mobile-list').waitFor();
  await saved(page);
  let data = await boardJson(page);
  assert.equal(data.items.filter((p) => p.type === 'note').length, 0, 'note left the board');
  assert.equal(data.items.find((p) => p.type === 'shelf').items.length, 1, 'note is on the shelf');
  await page.getByRole('button', { name: 'Undo' }).click();
  await saved(page);
  data = await boardJson(page);
  assert.equal(data.items.filter((p) => p.type === 'note').length, 1, 'undo puts it back');
});

await test('on a phone, a content-locked panel opens with your password', async (newPage) => {
  const desk = await newPage();
  const email = await register(desk);
  const list = await addPanel(desk, 'List');
  await addTodo(list, 'Behind the lock');
  await list.getByRole('button', { name: 'Panel menu' }).click();
  await desk.getByRole('button', { name: 'Lock content' }).click();
  await saved(desk);
  const page = await newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await login(page, email);
  await page.locator('.mobile-item').first().click();
  await page.getByPlaceholder('Your password').fill('wrong-password');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await page.getByText('Wrong password').waitFor();
  assert.equal(await page.getByText('Behind the lock').count(), 0);
  await page.getByPlaceholder('Your password').fill('secret123');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await page.getByText('Behind the lock').waitFor();
});

await browser.close();
const failed = results.filter(([, ok]) => !ok).length;
console.log(`\n${results.length} tests, ${failed} failed`);
process.exit(failed ? 1 : 0);
