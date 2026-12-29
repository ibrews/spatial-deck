// QR codes without a QR service, and the one-file export opened from file:// with no network at all.
//   node --test tools/tests/offline.browser.mjs     (setup: browser.mjs)
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';
import { deckPage, launch, serve, shot } from './browser.mjs';

let browser, server, dir;
before(async () => { browser = await launch(); server = await serve(); dir = mkdtempSync(path.join(os.tmpdir(), 'sd-one-')); });
after(async () => { await browser?.close(); server?.stop(); rmSync(dir, { recursive: true, force: true }); });

const REFERENCE = '8t58jj.4iumo1.6gvntp.6h0j19.6gvucd.4jjvb5.8tz2pr.1864g.6lcsjg.6okk8h.ykikw.7ezocq.4ucgss.3nezu9.3fgl24.3ta8s2.44xnsc.86xlv9.5xba7o.4q5802.5dibjr.tlb3.8tf8t8.4jchlf.6gv378.6gvifj.6h8lj2.4imk6i.8u5y7o';
const TALK = [{ year: 'CH 1', accent: 'teal', lesson: { title: 'Offline', short: 'OFFLINE', tagline: 'x', tags: '' }, cases: [
  { use: 'core/intro-avatar', notes: 'n' }, { use: 'core/venn', notes: 'n' },
  { title: 'Picture', subtitle: 's', img: 'images/ch1-case1-archviz.png', bullets: ['one'], notes: 'n' },
  { title: 'Embedded', subtitle: 's', img: 'IFRAME:https://example.com/demo', bullets: [], notes: 'n' },
  { title: 'Placed', subtitle: 's', layout: 'placed', notes: 'n', placedItems: [{ type: 'img', src: 'images/ch1-case2-theater.png', x: 5, y: 20, w: 40, h: 50 },
    { type: 'qr-card', url: 'https://example.com/a?x=1&y=2', label: 'Scan', x: 60, y: 20, w: 20, h: 40 }] }] }];

test('QR codes are drawn by the deck, match the standard, and replace the old web service', async () => {
  const { context, page } = await deckPage(browser, { sections: TALK });
  const asked = []; page.on('request', (r) => asked.push(r.url()));
  await page.goto(server.url);
  const got = await page.evaluate(() => {
    const m = sdQR.matrix('https://github.com/ibrews/spatial-deck');
    const d = document.createElement('div'); d.innerHTML = '<img src="https://api.qrserver.com/v1/create-qr-code/?size=9x9&data=https%3A%2F%2Fexample.com%2F">'; sdQR.localize(d);
    let long; try { sdQR.matrix('x'.repeat(2332)); } catch (e) { long = e.message; }
    return { size: m.length, rows: m.map((r) => parseInt(r.join(''), 2).toString(36)).join('.'), same: d.firstChild.src === sdQR('https://example.com/'), long,
      cards: [...document.querySelectorAll('.qr-card img')].map((i) => [i.src.slice(0, 18), i.alt, i.naturalWidth]) };
  });
  assert.equal(got.size, 29);
  // Reference: api.qrserver.com, same text at level M, compared module by module when this was written.
  assert.equal(got.rows, REFERENCE);
  assert.ok(got.same); assert.match(got.long, /too long/);
  assert.deepEqual(got.cards.map((c) => c[1]), ['QR code: https://example.com/a?x=1&y=2', 'QR code: github.com/ibrews/spatial-deck']);
  got.cards.forEach((c) => { assert.equal(c[0], 'data:image/svg+xml'); assert.ok(c[2] > 0); });
  assert.equal(asked.filter((u) => u.includes('qrserver')).length, 0);
  assert.deepEqual(page.errors, []); await context.close();
});

test('a link too long for a QR code costs one picture, not the deck', async () => {
  const card = (url) => ({ title: 'Q', layout: 'placed', img: '', placedItems: [{ type: 'qr-card', x: 5, y: 5, w: 20, h: 30, url, label: 'l' }] });
  const { page, context } = await deckPage(browser, { sections: [{ year: 'CH 1', accent: 'teal', lesson: { title: 'L', short: 'L', tagline: 'x', tags: '' }, cases: [card('https://x.test/' + 'a'.repeat(2400)), card('https://x.test/')] }] });
  await page.goto(server.url);
  assert.deepEqual(page.errors, []);
  assert.deepEqual(await page.evaluate(() => [allSlides.at(-1).dataset.type, ...[...document.querySelectorAll('.placed-qr img')].map((i) => decodeURIComponent(i.src).includes('too long'))]), ['close', true, false]);
  await context.close();
});

test('the one-file export presents from file:// with nothing missing', async () => {
  const { context, page } = await deckPage(browser, { sections: TALK, context: { acceptDownloads: true } });
  // Stand-ins for the two hosts the deck uses, so the test runs without a connection.
  const face = (n, r) => `@font-face{font-family:'Archivo';src:url(https://fonts.gstatic.com/${n}.woff2) format('woff2');unicode-range:${r};}`;
  const cors = { 'access-control-allow-origin': '*' };
  await context.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ headers: cors, contentType: 'text/css', body: face('latin', 'U+0000-00FF') + face('greekext', 'U+1F00-1FFF') }));
  await context.route('https://fonts.gstatic.com/**', (r) => r.fulfill({ headers: cors, contentType: 'font/woff2', body: 'wOF2' }));
  await context.route('https://cdn.jsdelivr.net/**', (r) => r.fulfill({ headers: cors, contentType: 'text/javascript', body: 'export const REVISION="stub";' }));
  await page.goto(server.url + '#4'); await page.evaluate(() => { goTo(5); localStorage.setItem('sd-cfg', JSON.stringify({ ...JSON.parse(localStorage.getItem('sd-cfg') || '{}'), titleScale: 1.15 })); openExportModal(); });
  await page.click('#em-inline'); await page.waitForSelector('#em-progress .em-dl');
  await shot(page, 'offline-export.png');
  assert.match(await page.textContent('#em-progress'), /Still needs a connection:\s*https:\/\/example\.com\/demo/);
  assert.doesNotMatch(await page.textContent('#em-progress'), /Could not be read/);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('.em-dl')]);
  assert.match(dl.suggestedFilename(), /-offline\.html$/);
  const file = path.join(dir, 'talk.html'); await dl.saveAs(file); await context.close();

  const c2 = await browser.newContext({ viewport: { width: 1920, height: 1080 } }), net = [], local = [];
  await c2.route((u) => /^https?:$/.test(u.protocol), (r) => { net.push(r.request().url()); r.abort(); });
  const p = await c2.newPage(), errs = []; p.on('pageerror', (e) => { if (!/^THREE\.\w+ is not/.test(e.message)) errs.push(e.message); });  // the stub has no Scene
  p.on('requestfailed', (r) => { if (r.url().startsWith('file:')) local.push(r.url()); });
  await p.goto(pathToFileURL(file).href + '?look=swiss'); await p.waitForTimeout(600);
  assert.equal(await p.evaluate(() => document.querySelector('#export-modal').classList.contains('open')), false, 'the live page state is not baked in');
  assert.equal(await p.evaluate(() => document.querySelectorAll('.slide').length === allSlides.length), true);
  assert.equal(await p.evaluate(() => JSON.parse(localStorage.getItem('sd-cfg')).titleScale), 1.15, 'Settings made in the first browser reach the second');
  assert.equal(await p.evaluate(async () => (await import('three')).REVISION), 'stub');
  const res = await p.evaluate(async () => { const out = [];
    for (let i = 0; i < total; i++) { goTo(i); await new Promise((r) => setTimeout(r, 250));
      out.push(...[...allSlides[i].querySelectorAll('img')].filter((e) => !e.naturalWidth).map((e) => i + ' ' + e.getAttribute('src').slice(0, 60))); } return out; });
  assert.deepEqual(res, []);
  const venn = p.frames().find((f) => f.url().startsWith('blob:'));
  assert.ok(venn, 'the iframe module came along');
  assert.deepEqual(await venn.evaluate(() => [SDFrame.config.duration > 0, document.documentElement.dataset.look, document.querySelectorAll('svg').length > 0]), [true, 'swiss', true]);
  assert.deepEqual([...new Set(net)], ['https://example.com/demo'], 'only the embedded website asks for the network');
  assert.deepEqual(local.filter((u) => !u.endsWith('/notes-config.json')), []);
  assert.deepEqual(errs, []); await c2.close();
});

test('from file:// the dialog says why it cannot, and what to run instead', async () => {
  const c = await browser.newContext(), p = await c.newPage();
  await c.route((u) => /^https?:$/.test(u.protocol), (r) => r.abort());
  await p.goto(pathToFileURL(path.resolve(import.meta.dirname, '../../index.html')).href);
  await p.evaluate(() => openExportModal());
  assert.ok(await p.isDisabled('#em-inline'));
  assert.match(await p.textContent('#export-box'), /bundle_offline\.py/); await c.close();
});

test('with Three.js out of reach the bonus slide still shows, without an error', async () => {
  const { context, page } = await deckPage(browser); const said = []; page.on('console', (m) => said.push(m.text()));
  await page.goto(server.url); await page.evaluate(() => goTo(allSlides.findIndex((s, i) => getSlideTitle(i).includes('Best XR Project'))));
  for (let i = 0; i < 50 && !said.some((t) => t.includes('Three.js did not load')); i++) await page.waitForTimeout(100);
  assert.ok(said.some((t) => t.includes('Three.js did not load'))); assert.deepEqual(page.errors, []); await context.close();
});

test('the 3D monocle does not start on a slide you already left, and a browser without WebGL gets the slide', async () => {
  const { context, page } = await deckPage(browser); const said = []; page.on('console', (m) => said.push(m.text())); let asked = 0;
  await context.route('https://cdn.jsdelivr.net/**', async (r) => { asked++; await new Promise((ok) => setTimeout(ok, 600));
    await r.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'text/javascript', body: 'export class WebGLRenderer{constructor(){window.made=(window.made||0)+1;throw new Error("no WebGL");}}' }); });
  await page.goto(server.url); const bonus = await page.evaluate(() => { const i = allSlides.findIndex((s, k) => getSlideTitle(k).includes('Best XR Project')); goTo(i); return i; });
  while (!asked) await page.waitForTimeout(50);
  await page.evaluate(() => goTo(1)); await page.waitForTimeout(1200); assert.equal(await page.evaluate(() => window.made), undefined);
  await page.evaluate((i) => goTo(i), bonus); await page.waitForTimeout(1200); assert.equal(await page.evaluate(() => window.made), 1);
  assert.ok(said.some((t) => t.includes('no WebGL'))); assert.deepEqual(page.errors, []); await context.close();
});

test('offline frames report blocked remote images and dynamic images retain the version query', async () => {
  const { context, page } = await deckPage(browser);
  const photo = 'images/My%20photo.png?v=1';
  await context.route('**/fixture.html', r => r.fulfill({ contentType: 'text/html', body: '<head></head><img src="https://media.test/p.png">' }));
  await context.route('**/images/My%20photo.png?v=1', r => r.fulfill({ contentType: 'image/png', body: Buffer.from('photo') }));
  await page.goto(server.url);
  await context.route(server.url, r => r.fulfill({ contentType: 'text/html', body: '<head></head>"IFRAME:fixture.html"' }));
  const result = await page.evaluate(async src => {
    const img = document.createElement('img'); img.src = src; deck.append(img);
    const { blob, remote } = await buildStandalone();
    return { html: await blob.text(), remote };
  }, photo);
  assert.ok(result.remote.includes('https://media.test/p.png'));
  const copy = path.join(dir, 'query.html');
  writeFileSync(copy, result.html);
  await page.goto(pathToFileURL(copy).href);
  assert.match(await page.evaluate(src => SD_ASSET(src), photo), /^blob:/);
  await context.close();
});
