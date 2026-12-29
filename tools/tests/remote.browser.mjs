// tools/present.py: a phone (its own browser context, coming in over the LAN address) drives the deck on this computer.
//   node --test tools/tests/remote.browser.mjs     (setup: browser.mjs; skips when this machine has no LAN address)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { at, launch, MODULE_TALK, ROOT, shot } from './browser.mjs';

const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal)?.address;
const opts = { skip: lan ? false : 'no LAN address' };
let browser, proc, deckUrl, phoneUrl, root;

async function start(port = 0) {
  proc = spawn('python3', ['-u', path.join(ROOT, 'tools/present.py'), '--port', String(port), '--ip', lan, '--no-open'], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = ''; await new Promise((ok, no) => { proc.stdout.on('data', (c) => { out += c; if (/stops\.\r?\n/.test(out)) ok(); }); proc.on('exit', (c) => no(new Error('present.py exited ' + c + ' ' + out))); });
  deckUrl = /deck\s+(\S+)/.exec(out)[1]; phoneUrl = /phone\s+(\S+)/.exec(out)[1]; root = new URL(phoneUrl).origin;
}
before(async () => { if (!lan) return; browser = await launch(); await start(); });
after(async () => { await browser?.close(); proc?.kill(); });

const blockNet = (c) => c.route((u) => !['localhost', '127.0.0.1', lan].includes(u.hostname) && /^https?:$/.test(u.protocol), (r) => r.abort());
// The injected SD_RELAY has to survive the swapped talk, so edit the real response instead of replacing it.
async function talk(context) {
  await context.route((u) => u.pathname === '/', async (r) => { const res = await r.fetch(); const body = (await res.text()).replace(/const SECTIONS = \[[\s\S]*?\n\];\n/, () => `const SECTIONS = ${JSON.stringify(MODULE_TALK)};\n`); r.fulfill({ response: res, body }); });
}
async function deck() {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } }); await blockNet(context); await talk(context);
  const page = await context.newPage(); page.errors = []; page.on('pageerror', (e) => page.errors.push(e.message));
  const up = page.waitForResponse((r) => r.url().endsWith('/_sd/deck')); await page.goto(deckUrl); await up; return { context, page };
}
async function phone(url = phoneUrl, size = { width: 390, height: 844 }) {
  const context = await browser.newContext({ viewport: size, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }); await blockNet(context); await talk(context);
  const page = await context.newPage(); page.errors = []; page.on('pageerror', (e) => page.errors.push(e.message)); await page.goto(url); return { context, page };
}
const until = async (page, fn, arg, msg) => { try { await page.waitForFunction(fn, arg, { timeout: 5000 }); } catch { assert.fail(msg || String(fn)); } };
const slideIs = (page, want) => until(page, (w) => { const s = slideSteps.get(allSlides[current]); return `${current}.${s ? s.current : 0}` === w; }, want, 'deck never reached ' + want);

test('a scanned phone sees notes and the next click, and its presses move the deck one click at a time', opts, async () => {
  const d = await deck(), p = await phone();
  assert.equal(new URL(p.page.url()).pathname + new URL(p.page.url()).search, '/r', 'the key is gone from the address');
  await d.page.evaluate(() => goTo(4)); await until(p.page, () => document.getElementById('notes').textContent.includes('Three clicks'));
  await shot(p.page, 'phone-notes.png');
  assert.equal(await p.page.textContent('#xl'), 'Next click');
  const steps = await d.page.evaluate(() => slideSteps.get(allSlides[4]).steps.length);
  assert.ok(steps >= 2);
  // Two taps per beat: the first may only finish the beat on screen, exactly like a clicker on the laptop.
  for (let i = 0; i < 20 && (await d.page.evaluate(() => current)) === 4; i++) { await p.page.tap('#next'); await p.page.waitForTimeout(120); }
  await slideIs(d.page, '5.0'); await until(p.page, () => document.getElementById('notes').textContent.includes('Let it orbit'));
  await p.page.tap('#back'); await until(d.page, () => current === 4);
  await p.page.tap('#blk'); await until(d.page, () => window._sdBlank === 'black'); await until(p.page, () => document.getElementById('blk').getAttribute('aria-pressed') === 'true');
  await p.page.tap('#next'); await until(d.page, () => !window._sdBlank); assert.equal(await d.page.evaluate(() => current), 4, 'the press that lifts the blackout does not also advance');
  await p.page.tap('#find'); await p.page.fill('#q', 'plain'); await p.page.tap('#list button'); await until(d.page, () => current === 6);
  assert.deepEqual(d.page.errors, []); assert.deepEqual(p.page.errors, []);
  await p.context.close(); await until(d.page, () => _phones === 0); await d.context.close();
});

test('the phone page fits the phone, upright and sideways', opts, async () => {
  const d = await deck();
  for (const [w, h] of [[390, 844], [320, 568], [844, 390]]) {
    const p = await phone(phoneUrl, { width: w, height: h }); await until(p.page, () => document.getElementById('strip').children.length > 3); await p.page.waitForTimeout(150);
    const m = await p.page.evaluate(() => ({ over: document.documentElement.scrollWidth - innerWidth, next: document.getElementById('next').getBoundingClientRect().toJSON(), notes: document.getElementById('notes').clientHeight, vh: innerHeight }));
    assert.ok(m.over <= 0, `${w}x${h} scrolls sideways by ${m.over}`);
    assert.ok(m.next.bottom <= m.vh && m.next.height >= 40 && m.next.width >= 44, `${w}x${h}: Next ${JSON.stringify(m.next)}`);
    assert.ok(m.notes >= 100, `${w}x${h}: ${m.notes}px of notes`); await shot(p.page, `phone-${w}x${h}.png`); await p.context.close();
  }
  await d.context.close();
});

test('the presenter window shows the code, and says when a phone is on', opts, async () => {
  const d = await deck(); const [win] = await Promise.all([d.context.waitForEvent('page'), d.page.keyboard.press('n')]);
  await win.setViewportSize({ width: 1240, height: 800 }); await until(win, () => document.getElementById('ph').classList.contains('can'));
  await win.click('#ph'); assert.equal(await win.textContent('#link code'), phoneUrl);
  await until(win, () => document.querySelector('#link img').naturalWidth > 0); await shot(win, 'phone-pairing.png');
  await win.keyboard.press('Escape'); assert.equal(await win.isVisible('#link'), false);
  const p = await phone(); await until(win, () => document.getElementById('ph').textContent === 'Phone \u00b7 1');
  assert.equal(await d.page.evaluate(() => document.body.innerText.includes('/r?k=')), false, 'the projector never shows the address');
  await p.context.close(); await d.context.close();
});

test('with the laptop gone the phone says so, drops presses, and picks up again by itself', opts, async () => {
  let d = await deck(); const p = await phone(); await until(p.page, () => document.getElementById('strip').children.length > 3);
  await d.context.close(); await until(p.page, () => document.body.classList.contains('lost')); await shot(p.page, 'phone-lost.png');
  await p.page.tap('#next', { force: true }); await p.page.tap('#next', { force: true });
  d = await deck(); await until(p.page, () => !document.body.classList.contains('lost')); await p.page.waitForTimeout(300);
  assert.equal(await at(d.page), await d.page.evaluate(() => nextVisible(0, 1) + '.0'), 'presses made while the laptop was away are not replayed');
  await d.context.close(); await p.context.close();
});

test('a deck whose timers are slowed behind another window still counts as there', opts, async () => {
  const d = await deck(), p = await phone(); await until(p.page, () => document.getElementById('strip').children.length > 3);
  await d.page.evaluate(() => { for (let i = 1; i < 9999; i++) clearInterval(i); });  // the harshest form of background throttling
  await p.page.waitForTimeout(9000); assert.equal(await p.page.evaluate(() => document.body.classList.contains('lost')), false);
  await p.page.tap('#next'); await until(d.page, () => current === 2); await d.context.close(); await p.context.close();
});

test('a second deck tab takes over and the first steps back', opts, async () => {
  const a = await deck(), b = await deck(), p = await phone(); await until(p.page, () => document.getElementById('strip').children.length > 3);
  const was = await at(a.page); await p.page.tap('#next'); await until(b.page, () => current === 2); assert.equal(await at(a.page), was);
  assert.match(await a.page.textContent('#sd-toast'), /another window/); await a.context.close(); await b.context.close(); await p.context.close();
});

test('presses made while the deck was frozen are dropped, not played back', opts, async () => {
  const d = await deck(), p = await phone(); await until(p.page, () => document.getElementById('strip').children.length > 3); const was = await d.page.evaluate(() => current);
  const frozen = d.page.evaluate(() => { const t = Date.now(); while (Date.now() - t < 4000); }); await p.page.waitForTimeout(300);
  for (let i = 0; i < 3; i++) await p.page.tap('#next');
  await frozen; await d.page.waitForTimeout(500); assert.equal(await d.page.evaluate(() => current), was);
  await p.page.tap('#next'); await until(d.page, (n) => current === n + 1, was); await d.context.close(); await p.context.close();
});

test('coming back to the first deck tab gives it the phone again', opts, async () => {
  const a = await deck(), b = await deck(), p = await phone(); await until(p.page, () => document.getElementById('strip').children.length > 3);
  await until(a.page, () => /another window/.test(document.getElementById('sd-toast')?.textContent)); await b.context.close();
  const was = await a.page.evaluate(() => current); await a.page.evaluate(() => dispatchEvent(new Event('focus')));
  await until(a.page, () => _phones === 1); await until(p.page, () => !document.body.classList.contains('lost')); await p.page.tap('#next');
  await until(a.page, (n) => current === n + 1, was); await a.context.close(); await p.context.close();
});

test('another website cannot take the deck\u2019s place by framing it, and the presenter previews still load', opts, async () => {
  const d = await deck();
  const evil = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(`<iframe src="${deckUrl}"></iframe>`); }); evil.unref(); await new Promise((ok) => evil.listen(0, '127.0.0.1', ok));
  const e = await d.context.newPage(); await e.goto(`http://127.0.0.1:${evil.address().port}/x`); await e.waitForTimeout(2000);
  assert.equal(await d.page.evaluate(() => document.getElementById('sd-toast')), null, 'the real deck was pushed out'); await e.close(); evil.close();
  await d.page.bringToFront(); const [win] = await Promise.all([d.context.waitForEvent('page'), d.page.keyboard.press('n')]);
  await win.waitForSelector('.pv iframe'); let live; for (let i = 0; i < 50 && !live; i++) { await win.waitForTimeout(100); live = await win.frames()[1]?.evaluate(() => typeof allSlides !== 'undefined' && allSlides.length).catch(() => 0); }
  assert.ok(live > 3, 'preview did not load'); await d.context.close();
});

test('a one-file export does not carry the key', opts, async () => {
  const d = await deck(); const html = await d.page.evaluate(async () => (await buildStandalone()).blob.text());
  assert.ok(html.includes('const SECTIONS')); assert.ok(!html.includes(new URL(phoneUrl).searchParams.get('k'))); assert.ok(!html.includes('window.SD_RELAY={')); await d.context.close();
});

test('nobody gets in without the key, and private files are never served', opts, async () => {
  const get = (u, o) => fetch(u, { redirect: 'manual', ...o });
  for (const u of ['/', '/index.html', '/r', '/r?k=wrong', '/_sd/events', '/images/ch1-case1-archviz.png']) assert.equal((await get(root + u)).status, 403, u);
  assert.equal((await get(root + '/_sd/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"cmd":"next"}' })).status, 403);
  const r = await get(phoneUrl); assert.equal(r.status, 303); const cookie = r.headers.get('set-cookie').split(';')[0];
  assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  const inn = { headers: { Cookie: cookie } };
  const page = await (await get(root + '/', inn)).text(); assert.ok(page.includes('const SECTIONS')); assert.ok(!page.includes('window.SD_RELAY={'), 'a phone is never the deck');
  for (const u of ['/.git/config', '/%2egit/config', '/tools/present.py', '/tools/../.git/config', '/notes-config.json', '/slides/']) assert.equal((await get(root + u, inn)).status, 404, u);
  assert.equal((await get(root + '/_sd/deck', { method: 'POST', headers: { ...inn.headers, 'Content-Type': 'application/json' }, body: '{"type":"page","html":"x"}' })).status, 404, 'a phone cannot replace the page other phones get');
  // Another website open in a browser on this computer.
  const post = (h) => get(deckUrl + '_sd/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json', ...h }, body: '{"cmd":"next"}' });
  assert.equal((await post({ Origin: 'https://evil.example' })).status, 403);
  assert.equal((await get(deckUrl + '_sd/events?as=deck', { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await get(deckUrl + '_sd/cmd', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{"cmd":"next"}' })).status, 400);
});

test('video files answer byte ranges, so a clip can seek', opts, async () => {
  const u = deckUrl + 'favicon.svg', all = Buffer.from(await (await fetch(u)).arrayBuffer());
  const part = async (range) => { const r = await fetch(u, { headers: { Range: range } }); return [r.status, r.headers.get('content-range'), Buffer.from(await r.arrayBuffer()).toString()]; };
  assert.deepEqual(await part('bytes=0-9'), [206, `bytes 0-9/${all.length}`, all.subarray(0, 10).toString()]);
  assert.deepEqual(await part('bytes=20-'), [206, `bytes 20-${all.length - 1}/${all.length}`, all.subarray(20).toString()]);
  assert.deepEqual(await part('bytes=-5'), [206, `bytes ${all.length - 5}-${all.length - 1}/${all.length}`, all.subarray(-5).toString()]);
  assert.equal((await part('bytes=999999-'))[0], 416); assert.equal((await fetch(u)).headers.get('accept-ranges'), 'bytes');
});

test('lost phone sends no requests and a double Next only clears black', opts, async () => {
  const d = await deck(), p = await phone();
  await until(p.page, () => !document.body.classList.contains('lost') && document.getElementById('blk').hasAttribute('aria-pressed'));
  await p.page.tap('#blk');
  await until(p.page, () => document.getElementById('blk').getAttribute('aria-pressed') === 'true');
  await p.page.evaluate(() => { const next = document.getElementById('next'); next.click(); next.click(); });
  await until(d.page, () => !window._sdBlank);
  await d.page.waitForTimeout(500);
  assert.equal(await d.page.evaluate(() => current), 1);
  await d.context.close();
  await until(p.page, () => document.body.classList.contains('lost'));
  const sent = [];
  p.page.on('request', r => { if (r.url().endsWith('/_sd/cmd')) sent.push(r.url()); });
  await p.page.evaluate(() => document.getElementById('next').click());
  await p.page.waitForTimeout(150);
  assert.deepEqual(sent, []);
  await p.context.close();
});

test('a delayed update from a replaced tab never reaches the phone', opts, async () => {
  const a = await deck(), p = await phone();
  await until(a.page, () => _phones === 1);
  let release, held;
  const wait = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { held = resolve; });
  await a.context.route('**/_sd/deck', async r => {
    if (r.request().postDataJSON().type === 'state') { held(); await wait; }
    await r.continue();
  });
  await a.page.evaluate(() => goTo(3));
  assert.equal(await Promise.race([ready.then(() => true), a.page.waitForTimeout(5000)]), true, 'captured the first tab’s post');
  const b = await deck();
  await b.page.evaluate(() => goTo(4));
  await until(p.page, () => document.getElementById('notes').textContent.includes('Three clicks'));
  const late = a.page.waitForResponse(r => r.url().endsWith('/_sd/deck') && r.request().postDataJSON().type === 'state');
  release();
  await late;
  await p.page.waitForTimeout(200);
  assert.match(await p.page.textContent('#notes'), /Three clicks/);
  await a.context.close(); await b.context.close(); await p.context.close();
});
