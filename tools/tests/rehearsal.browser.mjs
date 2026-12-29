// Length cuts, skipped slides, rehearsal recording and the Timing page.
//   node --test tools/tests/rehearsal.browser.mjs     (setup: browser.mjs)
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { deckPage, launch, serve, shot, withSections } from './browser.mjs';

let browser, server;
before(async () => { browser = await launch(); server = await serve(); });
after(async () => { await browser?.close(); server?.stop(); });

const ch = (n, extra = {}, cases) => ({ year: 'CH ' + n, accent: ['teal', 'purple', 'amber', 'rose'][n - 1], lesson: { title: 'Lesson ' + n, short: 'TOPIC ' + n, tagline: 't', tags: '', notes: 'Say it.', secs: 30 }, cases, ...extra });
const cs = (title, extra = {}) => ({ title, subtitle: 's', img: '', bullets: ['b'], notes: 'Notes.', secs: 60, ...extra });
// 0 settings 1 cover 2 agenda 3 L1 4 A 5 B 6 L2 7 C 8 L3 9 D 10 E, then bonus, map, takeaways, close
const TALK = [ch(1, {}, [cs('A'), cs('B', { only: ['long'] })]), ch(2, { only: 'long' }, [cs('C')]), ch(3, {}, [cs('D', { secs: 90 }), cs('E', { only: 'long' })])];
const CUTS = [{ id: 'long', label: 'Full', minutes: 20 }, { id: 'short', label: 'Short', minutes: 10 }];
const hidden = (p) => p.evaluate(() => allSlides.map((s, i) => (s.dataset.hidden === '1' ? i : 0)).filter(Boolean));
// Move the clock instead of waiting: `sec` seconds pass on the current slide.
const pass = async (p, sec) => { await p.evaluate((s) => { _talkStartTime -= s * 1000; stageChanged(); }, sec); await p.waitForTimeout(40); };
const go = async (p, i) => { await p.evaluate((n) => goTo(n), i); await p.waitForTimeout(40); };
async function presenter(page, context) { const [win] = await Promise.all([context.waitForEvent('page'), page.keyboard.press('n')]); await win.setViewportSize({ width: 1240, height: 800 }); await win.waitForFunction(() => document.getElementById('strip').children.length > 3); return win; }

test('?cut= drops slides and chapters everywhere the audience counts them', async () => {
  const { context, page } = await deckPage(browser, { sections: TALK, cuts: CUTS });
  await page.goto(server.url); assert.deepEqual(await hidden(page), []); assert.equal(await page.evaluate(() => talkTarget()), 1200);
  await page.goto(server.url + '?cut=short'); assert.deepEqual(await hidden(page), [5, 6, 7, 10]);
  const got = await page.evaluate(() => { startMap(); return { target: talkTarget(), agenda: [...document.querySelectorAll('.slide-agenda .agenda-list li')].filter((l) => l.style.display !== 'none').map((l) => l.innerText.replace(/\s+/g, ' ').trim()), badge: document.querySelector('.slide-agenda .ey-badge').textContent,
    cue: getSlideNotes(8), said: getSlideNotes(2), map: document.getElementById('map-svg').textContent }; });
  assert.equal(got.target, 600); assert.deepEqual(got.agenda, ['01 TOPIC 1', '02 TOPIC 3']); assert.equal(got.badge, '10 minutes');
  assert.match(got.cue, /Signpost: "Second: TOPIC 3/); assert.doesNotMatch(got.said, /TOPIC 2/); assert.doesNotMatch(got.map, /TOPIC 2/); assert.match(got.map, /TOPIC 3/);
  await go(page, 2); await page.waitForTimeout(process.env.SD_SHOTS ? 1200 : 0); await shot(page, 'cut-agenda.png'); await go(page, 4); await page.keyboard.press('ArrowRight'); assert.equal(await page.evaluate(() => current), 8);
  const said = []; page.on('console', (m) => said.push(m.text())); await page.goto(server.url + '?cut=nope');
  assert.ok(said.some((t) => /not one of this deck/.test(t))); assert.deepEqual(await hidden(page), []); assert.deepEqual(page.errors, []); await context.close();
});

test('a deck without CUTS ignores `only` and behaves as before', async () => {
  const { context, page } = await deckPage(browser, { sections: TALK }); await page.goto(server.url + '?cut=short');
  assert.deepEqual(await hidden(page), []); assert.deepEqual(await page.evaluate(() => _consoleState().cuts), []); assert.deepEqual(page.errors, []); await context.close();
});

test('running late: the presenter window switches to the short cut, only ahead of you, and keeps the slot', async () => {
  const { context, page } = await deckPage(browser, { sections: TALK, cuts: CUTS }); await page.goto(server.url); const win = await presenter(page, context);
  await go(page, 3); await page.waitForFunction(() => _talkStartTime); await go(page, 5); await pass(page, 500);
  await win.waitForFunction(() => /ends/.test(document.getElementById('cut').textContent));
  const before = await page.evaluate(() => ({ fin: _cutInfo().map((c) => Math.round(c.finish)), pace: talkPace().finish }));
  assert.ok(Math.abs(before.fin[0] - before.pace) <= 1); assert.equal(before.fin[0] - before.fin[1], 30 + 60 + 60, 'the short cut ends sooner by exactly the slides it drops');
  await shot(win, 'cut-switch.png');
  await win.selectOption('#cut', 'short'); await page.waitForFunction(() => _cut === 'short');
  assert.deepEqual(await hidden(page), [6, 7, 10], 'slide 5 is on screen and already spoken, so it stays');
  assert.equal(await page.evaluate(() => talkTarget()), 1200, 'the slot did not shrink'); const fin = await page.evaluate(() => talkPace().finish); assert.ok(Math.abs(fin - before.fin[1]) < 5, `ends at ${fin}, promised ${before.fin[1]}`);  // this slide is over its time, so real seconds still add up
  await page.keyboard.press('ArrowRight'); assert.equal(await page.evaluate(() => current), 8);
  await page.reload(); await page.waitForFunction(() => window._sdBooted && _cut === 'short'); assert.deepEqual(await hidden(page), [6, 7, 10], 'a reload keeps the cut');
  await win.selectOption('#cut', 'long').catch(() => {}); await page.waitForFunction(() => _cut === 'long'); assert.deepEqual(await hidden(page), [6, 7], 'slides you are already past do not come back');
  assert.equal(await page.evaluate(() => allSlides[0].dataset.hidden), '1'); assert.deepEqual(page.errors, []); await context.close();
});

test('a cut or a skip chosen before the clock starts survives a reload; an edited deck gets its cut worked out again', async () => {
  const titled = (t, only) => ({ title: t, img: '', bullets: ['x'], notes: 'n', ...(only && { only }) });
  const talk = (extra = []) => [{ year: 'CH 1', accent: 'teal', lesson: { title: 'L', short: 'L', tagline: 'x', tags: '' }, cases: [...extra, titled('One'), titled('Long', 'a|b'), titled('Two'), titled('Three')] }];
  const cuts = [{ id: 'a|b', label: '40', minutes: 40 }, { id: '20', label: '20', minutes: 20 }];
  const gone = (p) => p.evaluate(() => [_cut, _cutMin, ...allSlides.map((s, i) => s.dataset.hidden === '1' && i ? getSlideTitle(i) : '').filter(Boolean)]);
  const { context, page } = await deckPage(browser, { sections: talk(), cuts }); await page.goto(server.url);
  const win = await presenter(page, context); await win.selectOption('#cut', '20'); await page.waitForFunction(() => _cut === '20');
  await page.evaluate(() => stageCommand('skip', allSlides.findIndex((s, i) => getSlideTitle(i) === 'Two'))); await page.waitForTimeout(60);
  await page.reload(); await page.waitForFunction(() => window._sdBooted); assert.deepEqual(await gone(page), ['20', 20, 'Long', 'Two']);
  await win.selectOption('#cut', 'a|b'); await page.waitForFunction(() => _cut === 'a|b'); assert.deepEqual(await gone(page), ['a|b', 40, 'Two']);
  await win.selectOption('#cut', '20'); await page.waitForFunction(() => _cut === '20'); await go(page, 5); await page.waitForTimeout(60);
  await context.unrouteAll(); await withSections(context, talk([titled('New')]), undefined, cuts);
  await page.reload(); await page.waitForFunction(() => window._sdBooted && _talkStartTime); assert.deepEqual(await gone(page), ['20', 20, 'Long', 'Two'], 'the cut and the skipped case follow their titles');
  assert.deepEqual(page.errors, []); await context.close();
});

test('a full-screen case follows its heading after a swap', async () => {
  const full = title => cs(title, { layout: 'full', img: 'favicon.svg' });
  const { context, page } = await deckPage(browser, { sections: [ch(1, {}, [full('One'), full('Two')])] });
  await page.goto(server.url); await go(page, 5);
  await context.unrouteAll(); await withSections(context, [ch(1, {}, [full('Two'), full('One')])]);
  await page.reload(); await page.waitForFunction(() => window._sdBooted);
  assert.deepEqual(await page.evaluate(() => [current, getSlideTitle(current)]), [4, 'Two']);
  assert.deepEqual(page.errors, []); await context.close();
});

test('skip one slide from the private list, and bring it back', async () => {
  const { context, page } = await deckPage(browser, { sections: TALK }); await page.goto(server.url); const win = await presenter(page, context); await go(page, 3); await page.waitForTimeout(60);
  await win.click('#find'); await win.fill('#q', 'C'); const row = win.locator('#list div', { has: win.locator('.n', { hasText: /^7$/ }) });
  await row.locator('.sk').click(); await page.waitForFunction(() => allSlides[7].dataset.hidden === '1'); await win.waitForFunction(() => [...document.querySelectorAll('#list .sk')].some((b) => b.textContent === 'Keep')); await shot(win, 'skip-slide.png');
  await page.evaluate(() => goTo(6)); await page.keyboard.press('ArrowRight'); assert.equal(await page.evaluate(() => current), 8);
  await page.reload(); await page.waitForFunction(() => window._sdBooted); assert.equal(await page.evaluate(() => allSlides[7].dataset.hidden), '1', 'survives a reload');
  await win.waitForFunction(() => !document.body.classList.contains('lost')); await row.locator('.sk').click(); await page.waitForFunction(() => allSlides[7].dataset.hidden !== '1');
  assert.equal(await page.evaluate(() => (stageCommand('skip', current), allSlides[current].dataset.hidden)), undefined, 'never the slide on screen'); await context.close();
});

test('a run is recorded per slide, survives a reload, and can become the plan', async () => {
  const { context, page } = await deckPage(browser, { sections: TALK, agenda: { title: 'Plan', time: '10 minutes', why: 'w' } }); await page.goto(server.url); const win = await presenter(page, context);
  await win.click('#tim'); await win.waitForSelector('#times.open'); assert.match(await win.textContent('#times h1'), /No rehearsals yet/); await win.click('#times .bar button');
  await go(page, 3); await page.waitForFunction(() => _talkStartTime); await page.waitForTimeout(60);
  await pass(page, 40); assert.equal(await page.evaluate(() => readRuns().length), 0, 'under a minute is not a rehearsal');
  await go(page, 4); await pass(page, 150); await go(page, 5); await pass(page, 20);
  await page.reload(); await page.waitForFunction(() => window._sdBooted && current === 5); await pass(page, 25);
  await go(page, 4); await pass(page, 10); await go(page, 8); await pass(page, 45); const last = await page.evaluate(() => total - 1); await go(page, last); await pass(page, 600);
  const r = await page.evaluate(() => runReport()); assert.equal(r.runs.length, 1); const near = (k, v) => assert.ok(Math.abs(r.runs[0].secs[k] - v) < 3, `${k}: ${r.runs[0].secs[k]} vs ${v}`);
  near('lesson:Lesson 1', 40); near('case:A', 160); near('case:B', 45); near('lesson:Lesson 3', 45); assert.ok(Math.abs(r.runs[0].total - 290) < 4, 'questions on the closing slide do not count');
  await win.waitForFunction(() => !document.body.classList.contains('lost')); await win.click('#tim'); await win.waitForSelector('#times tbody tr');
  const text = await win.textContent('#times'); assert.match(text, /4:5\d for 4 of 13 slides/); assert.match(text, /Longest over what the notes suggest: A \(\+1:4\d\), Lesson 3 \(\+0:1\d\)/); await shot(win, 'timing.png');
  await win.click('text=Plan from this run'); await win.waitForSelector('text=Plan from the notes');
  const plan = await page.evaluate(() => [talkPlan()[4], talkPlan()[7]]); assert.ok(Math.abs(plan[0] - 160) < 3); assert.equal(plan[1], 60, 'a slide the run skipped keeps its own time');
  await win.click('text=Plan from the notes'); await page.waitForFunction(() => talkPlan()[4] === 60);
  // The next run is a new row; the one in progress cannot be deleted from under itself.
  assert.equal(await win.locator('text=Delete this run').count(), 0); await page.evaluate(() => talkReset()); await page.waitForTimeout(60); await win.click('text=Back to the talk'); await win.click('#tim');
  await win.click('text=Delete this run'); await win.click('text=Press again to delete'); await win.waitForSelector('text=No rehearsals yet'); assert.deepEqual(page.errors, []); await context.close();
});

test('a cut link falls back, an explicit jump works, and an edited reload follows the case', async () => {
  const { context, page } = await deckPage(browser, { sections: TALK, cuts: CUTS });
  await page.goto(server.url + '?cut=short#7');
  assert.equal(await page.evaluate(() => current), 4);
  await page.evaluate(() => goTo(7));
  assert.equal(await page.evaluate(() => current), 7);
  await page.goto(server.url + '?cut=long#5');
  assert.equal(await page.evaluate(() => _talkStartTime), null);
  await page.keyboard.press('b');
  await context.unrouteAll();
  await withSections(context, [ch(1, {}, [cs('B'), cs('A')]), ...TALK.slice(1)], undefined, CUTS);
  await page.reload();
  assert.deepEqual(await page.evaluate(() => [current, window._sdBlank]), [4, 'black']);
  await context.unrouteAll();
  await withSections(context, [ch(1, {}, [cs('B', { only: 'short' }), cs('A')]), ...TALK.slice(1)], undefined, CUTS);
  await page.reload();
  assert.deepEqual(await page.evaluate(() => [current, window._sdBlank]), [3, 'black']);
  await context.close();
});

test('corrupt session data cannot hide every exit or break the clock', async () => {
  const { context, page } = await deckPage(browser, { sections: TALK, cuts: CUTS });
  await page.goto(server.url + '#4');
  await page.waitForTimeout(100);
  await page.evaluate(() => {
    _saveLive();
    const d = JSON.parse(sessionStorage.getItem(_liveKey));
    d.start = 'broken';
    d.hid = allSlides.map((_, i) => i);  // hiding the slide on screen too is never a real state
    sessionStorage.setItem(_liveKey, JSON.stringify(d));
    window.removeEventListener('pagehide', _saveLive);
  });
  await page.reload();
  assert.deepEqual(await page.evaluate(() => [current, talkElapsed(), nextVisible(current, 1)]), [4, 0, 5]);
  await context.close();
});

test('reload after 30 seconds keeps the first slide in the rehearsal', async () => {
  const { context, page } = await deckPage(browser, { sections: TALK });
  await page.goto(server.url + '#3');
  await page.evaluate(() => { talkResume(); });
  await page.waitForFunction(() => !!_run);
  await pass(page, 30);
  assert.equal(await page.evaluate(() => readRuns().length), 0);
  await page.reload();
  await go(page, 4); await pass(page, 30); await go(page, 5); await pass(page, 30);
  const times = await page.evaluate(() => readRuns()[0].secs);
  for (const key of ['lesson:Lesson 1', 'case:A', 'case:B']) assert.ok(Math.abs(times[key] - 30) < 3, key);
  await context.close();
});
