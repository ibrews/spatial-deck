// The presenter window in a real browser: what it shows, what its keys do, how it behaves when either window reloads.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { MODULE_TALK, ROOT, at, deckPage, launch, serve, shot } from './browser.mjs';
let b, srv;
before(async () => { b = await launch(); srv = await serve(); });
after(async () => { await b?.close(); srv?.stop(); });
async function open(url, opts) {
  const { page, context } = await deckPage(b, opts); await page.goto(url);
  const [pop] = await Promise.all([context.waitForEvent('page'), page.keyboard.press('n')]);
  pop.errors = []; pop.on('pageerror', (e) => pop.errors.push(e.message));
  await pop.waitForFunction(() => document.getElementById('ct').textContent); await pop.setViewportSize({ width: 1240, height: 800 });
  return { page, context, pop };
}
const txt = (p, id) => p.evaluate((i) => document.getElementById(i).textContent, id);
const preview = async (pop, k) => { const f = pop.frames().find((x) => x.url().includes('preview=' + k)); return f.evaluate(() => { const s = slideSteps.get(allSlides[current]); return `${current}.${s ? s.current : 0}`; }); };
const settle = (pop) => pop.waitForTimeout(500);

test('shows the live slide, the exact next click and the notes; keys typed into it drive the deck', async () => {
  const { page, context, pop } = await open(srv.url, { sections: MODULE_TALK, agenda: null });
  await pop.waitForFunction(() => document.querySelectorAll('iframe').length === 2); await pop.waitForTimeout(1500);
  assert.equal(await txt(pop, 'cn'), '1'); assert.match(await txt(pop, 'ct'), /^Is XR Right For Your Project\?$/);
  await pop.keyboard.press('PageDown'); await settle(pop); assert.equal(await at(page), '2.0');
  await pop.keyboard.press('PageDown'); await settle(pop); assert.equal(await at(page), '3.0');
  assert.equal(await txt(pop, 'notes'), 'Three clicks on this one.');
  assert.equal(await txt(pop, 'xt'), 'step 1 of 3'); assert.equal(await preview(pop, 'live'), '3.0'); assert.equal(await preview(pop, 'next'), '3.1');
  await pop.keyboard.press(' '); await pop.keyboard.press(' '); await pop.waitForTimeout(700);
  assert.equal(await at(page), '3.1'); assert.equal(await preview(pop, 'live'), '3.1'); assert.equal(await preview(pop, 'next'), '3.2');
  await page.evaluate(() => { showStep(3); }); await settle(pop); assert.equal(await txt(pop, 'xt'), 'Venn');
  assert.equal(await txt(pop, 'ct'), 'Your Name', 'a module slide is named by its heading, else by its module'); assert.equal(await preview(pop, 'next'), '4.0');
  await pop.waitForTimeout(600); await shot(pop, 'console-steps.png');
  await pop.keyboard.press('PageUp'); await settle(pop); assert.equal(await at(page), '3.2'); assert.equal(await preview(pop, 'live'), '3.2');
  await pop.keyboard.press('b'); await settle(pop);
  assert.equal(await page.evaluate(() => window._sdBlank), 'black'); assert.equal(await pop.getAttribute('#blk', 'aria-pressed'), 'true');
  await pop.click('#next'); await settle(pop); assert.equal(await page.evaluate(() => window._sdBlank), ''); assert.equal(await at(page), '3.2');
  await pop.keyboard.press('End'); await settle(pop); assert.ok(await pop.evaluate(() => document.getElementById('px').classList.contains('end')));
  assert.deepEqual([...page.errors, ...pop.errors], []); await context.close();
});

test('previews are silent copies: no sound, no saved state, no second presenter', async () => {
  const { page, context, pop } = await open(srv.url + '?look=swiss#4');
  await pop.waitForTimeout(1500); const f = pop.frames().find((x) => x.url().includes('preview=live'));
  assert.match(f.url(), /look=swiss/);
  assert.deepEqual(await f.evaluate(() => [typeof AudioContext === 'function', innerWidth, innerHeight, sessionStorage.getItem(_liveKey) !== null && _lastLive !== '', document.body.classList.contains('stage-on')]), [false, 1920, 1080, false, false]);
  await page.keyboard.press('ArrowRight'); await page.waitForTimeout(300);
  assert.equal(JSON.parse(await page.evaluate(() => sessionStorage.getItem(_liveKey))).slide, 5);
  await context.close();
});

test('slide picker finds by number and by words, privately', async () => {
  const { page, context, pop } = await open(srv.url);
  await pop.keyboard.press('/'); await pop.keyboard.type('red flags'); await shot(pop, 'console-picker.png'); await pop.keyboard.press('Enter'); await settle(pop);
  assert.match(await page.evaluate(() => getSlideTitle(current)), /Red Flags/);
  assert.equal(await page.evaluate(() => document.getElementById('search-overlay').classList.contains('open')), false);
  await pop.keyboard.press('g'); await pop.keyboard.type('5'); await pop.keyboard.press('Enter'); await settle(pop); assert.equal(await at(page), '5.0');
  await pop.click('#strip i:nth-child(3)'); await settle(pop); assert.equal(await at(page), '3.0');
  await context.close();
});

test('pace compares the clock with the plan for the slide you are on', async () => {
  const { page, context, pop } = await open(srv.url);
  const set = (slide, elapsed, on) => page.evaluate(([s, e, o]) => { if (!_talkStartTime) startTalkTimer(); goTo(s); return new Promise((r) => setTimeout(() => { _talkFrom = 1; _talkStartTime = Date.now() - e * 1000; _slideEl = e - o; _slideAt = current; r(talkPace()); }, 30)); }, [slide, elapsed, on]);
  const plan = await page.evaluate(() => talkPlan()), before5 = plan[1] + plan[2] + plan[3] + plan[4];
  await page.evaluate(() => setTalkTarget(0));
  assert.ok(Math.abs((await set(5, before5, 0)).behind) < 1.5, 'arriving on time is on pace');
  assert.ok(Math.abs((await set(5, before5 + 10, 10)).behind) < 1.5, 'still on pace inside the slide');
  assert.ok(Math.abs((await set(5, before5 + plan[5] + 60, plan[5] + 60)).behind - 60) < 1.5, 'a minute over on this slide');
  assert.ok(Math.abs((await set(5, before5 + 200, 0)).behind - 200) < 1.5, 'arrived 200 s late');
  assert.ok(Math.abs((await set(5, before5 - 45, 0)).behind + 45) < 1.5, '45 s early');
  const total = plan.reduce((a, s, i) => a + (i ? s : 0), 0), p = await set(5, before5 + 200, 0);
  assert.ok(Math.abs(p.finish - (total + 200)) < 1.5, 'finishes 200 s after the plan');
  await page.evaluate(() => { _talkStartTime = _talkStartTime; stageChanged(); }); await settle(pop);
  assert.match(await txt(pop, 'pace'), /^3:2\d behind$/); assert.equal(await pop.evaluate(() => document.getElementById('pace').className), 'late');
  // half the plan's time in the slot: the plan is squeezed to fit
  await page.evaluate((t) => setTalkTarget(t / 2), total); assert.ok(Math.abs((await set(5, before5 / 2, 0)).behind) < 1.5);
  await pop.fill('#slot', '45'); await pop.keyboard.press('Enter'); await settle(pop); assert.equal(await page.evaluate(() => talkTarget()), 2700);
  await context.close();
});

test('the slot length comes from the agenda until you set one', async () => {
  const { page, context } = await deckPage(b, { agenda: { title: 'A', time: '1.5 hours' } });
  await page.goto(srv.url); assert.equal(await page.evaluate(() => talkTarget()), 5400); await context.close();
});

test('reloading the deck mid-talk: the presenter window finds it again', async () => {
  const { page, context, pop } = await open(srv.url);
  await pop.keyboard.press('ArrowRight'); await pop.keyboard.press('ArrowRight'); await settle(pop);
  await page.reload(); await pop.waitForTimeout(1600); assert.equal(await at(page), '3.0');
  await pop.keyboard.press('ArrowRight'); await settle(pop); assert.equal(await at(page), '4.0'); assert.equal(await txt(pop, 'cn'), '4');
  assert.equal(await txt(pop, 'run'), 'Pause'); assert.equal(await pop.evaluate(() => document.body.classList.contains('lost')), false);
  await page.keyboard.press('n'); assert.equal(context.pages().length, 2, 'N focuses the window it already has');
  await page.close(); await pop.waitForFunction(() => document.body.classList.contains('lost'), null, { timeout: 9000 }); await shot(pop, 'console-lost.png');
  await context.close();
});

test('start, pause, and a reset that needs a second press', async () => {
  const { page, context, pop } = await open(srv.url);
  await pop.click('#run'); await settle(pop); assert.equal(await txt(pop, 'run'), 'Pause'); assert.equal(await at(page), '1.0');
  await pop.click('#run'); await settle(pop); assert.equal(await txt(pop, 'pace'), 'Paused');
  await pop.click('#reset'); await settle(pop); assert.ok(await page.evaluate(() => _talkStartTime)); await pop.click('#reset'); await settle(pop);
  assert.equal(await page.evaluate(() => _talkStartTime), null); assert.equal(await txt(pop, 'el'), '00:00');
  await context.close();
});

test('works from file://, including after a deck reload', async () => {
  const { page, context, pop } = await open(pathToFileURL(ROOT + '/index.html').href);
  await pop.waitForTimeout(1500); await pop.keyboard.press('ArrowRight'); await pop.waitForTimeout(700); assert.equal(await at(page), '2.0');
  assert.equal(await preview(pop, 'live'), '2.0'); assert.equal(await preview(pop, 'next'), '3.0');
  await page.reload(); await pop.waitForTimeout(1600); await pop.keyboard.press('ArrowRight'); await settle(pop); assert.equal(await at(page), '3.0');
  assert.deepEqual([...page.errors, ...pop.errors], []); await context.close();
});

test('a page that merely embeds the deck cannot drive it', async () => {
  const { page, context } = await deckPage(b);
  await page.goto(srv.url + 'styles/index.html'); await page.setContent(`<iframe src="${srv.url}" width=800 height=500></iframe>`); await page.waitForTimeout(1200);
  await page.evaluate(() => { for (const m of [{ type: 'hello' }, { type: 'cmd', cmd: 'goto', arg: 7 }]) frames[0].postMessage({ sdc: 1, ...m }, '*'); }); await page.waitForTimeout(200);
  assert.equal(await page.frames()[1].evaluate(() => current), 1); await context.close();
});

test('a blocked pop-up says so', async () => {
  const { page, context } = await deckPage(b); await page.goto(srv.url);
  await page.evaluate(() => { window.open = () => null; }); await page.keyboard.press('n');
  assert.match(await txt(page, 'sd-toast'), /blocked/); await context.close();
});

test('Timing pressed right after a deck reload still opens, before the windows have said hello again', async () => {
  const { page, context, pop } = await open(srv.url); await page.waitForFunction(() => _notesWin);
  await page.evaluate(() => { _notesWin = null; }); await pop.evaluate(() => window.opener.postMessage({ sdc: 1, type: 'cmd', cmd: 'runs' }, '*'));  // the state a reload leaves, without the race
  await pop.waitForSelector('#times.open', { timeout: 5000 }); assert.deepEqual([...page.errors, ...pop.errors], []); await context.close();
});
