// Stage safety in a real browser: ends hold, blackout, clicker F5, beat completion, step back, resume after a reload/crash.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { MODULE_TALK, at, deckPage, launch, serve, shot } from './browser.mjs';
let b, srv;
before(async () => { b = await launch(); srv = await serve(); });
after(async () => { await b?.close(); srv?.stop(); });
const blank = (p) => p.evaluate(() => document.getElementById('sd-blank')?.className || '');

test('one click too many keeps the closing slide up; ?loop wraps', async () => {
  const { page, context } = await deckPage(b);
  await page.goto(srv.url); await page.keyboard.press('End');
  const end = await at(page); assert.equal(await page.evaluate(() => allSlides[current].dataset.type), 'close');
  for (const k of ['PageDown', 'ArrowRight', ' ']) await page.keyboard.press(k);
  assert.equal(await at(page), end);
  await page.keyboard.press('Home'); await page.keyboard.press('PageUp'); assert.equal(await at(page), '1.0');
  await page.goto(srv.url + '?loop'); await page.keyboard.press('End'); await page.keyboard.press('PageDown');
  assert.equal(await at(page), '1.0');
  assert.deepEqual(page.errors, []); await context.close();
});

test('blackout: B and . go black, W goes white, the next press only restores the slide', async () => {
  const { page, context } = await deckPage(b);
  await page.goto(srv.url + '#4'); await page.waitForTimeout(500);
  for (const [key, cls] of [['b', 'black'], ['.', 'black'], ['w', 'white'], [',', 'white']]) {
    await page.keyboard.press(key); assert.equal(await blank(page), cls, key);
    if (key === 'b') {
      await shot(page, 'stage-blackout.png');
      assert.equal(await page.evaluate(() => document.elementFromPoint(960, 540).id), 'sd-blank');
    }
    await page.keyboard.press('PageDown'); assert.equal(await blank(page), ''); assert.equal(await at(page), '4.0');
  }
  await page.keyboard.press('b'); await page.keyboard.press('w'); assert.equal(await blank(page), 'white');
  await page.mouse.click(900, 500); assert.equal(await blank(page), ''); assert.equal(await at(page), '4.0');
  // typing a period in the search box is not a blackout
  await page.keyboard.press('/'); await page.keyboard.type('b.w'); assert.equal(await blank(page), '');
  // and the search itself works in the default (presentation) view: it is how you jump back to a slide in Q&A
  await page.fill('#search-input', 'red flags'); await page.waitForSelector('.sr'); assert.ok(await page.isVisible('#search-box'));
  await page.keyboard.press('Enter'); assert.match(await page.evaluate(() => allSlides[current].textContent), /Red Flags/);
  await context.close();
});

test('the clock starts on a real advance, not on a deep link', async () => {
  const { page, context } = await deckPage(b);
  await page.goto(srv.url + '#6'); await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => _talkStartTime), null);
  await page.keyboard.press('ArrowRight'); assert.ok(await page.evaluate(() => _talkStartTime));
  await context.close();
});

test("a clicker's F5 does not reload a running talk", async () => {
  const { page, context } = await deckPage(b);
  await page.goto(srv.url); await page.keyboard.press('ArrowRight');
  const allowed = await page.evaluate(() => { const e = new KeyboardEvent('keydown', { key: 'F5', bubbles: true, cancelable: true }); return document.body.dispatchEvent(e); });
  assert.equal(allowed, false);
  await page.evaluate(() => talkPause());
  assert.equal(await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'F5', bubbles: true, cancelable: true }))), true);
  await context.close();
});

test('a press during a module beat completes it; the next press moves on; back undoes one step', async () => {
  const { page, context } = await deckPage(b, { sections: MODULE_TALK, agenda: null });
  await page.goto(srv.url + '#3'); await page.waitForTimeout(700);
  assert.equal(await page.evaluate(() => SD.beatPlaying(allSlides[current])), true);
  await page.keyboard.press('PageDown'); await page.waitForTimeout(80);
  assert.equal(await at(page), '3.0', 'entry motion completed, still on step 0');
  assert.match(await page.evaluate(() => document.querySelector('.slide.active .ti-anim').style.transform), /translate\(160px, 0(px)?\) scale\(1\.5\)/);
  assert.equal(await page.evaluate(() => SD.beatPlaying(allSlides[current])), false);
  await page.keyboard.press('PageDown'); assert.equal(await at(page), '3.1');
  await page.keyboard.press('PageDown'); await page.keyboard.press('PageDown'); await page.waitForTimeout(50);
  assert.equal(await page.evaluate(() => allSlides[current].querySelector('.intro-title').classList.contains('on')), true, 'the bio beat was not skipped');
  await page.waitForTimeout(6500); const s = await at(page);
  await page.keyboard.press('PageUp'); assert.equal(await at(page), '3.' + (+s.split('.')[1] - 1), 'back undoes one step');
  // iframe module: 9 s entry motion
  await page.evaluate(() => goTo(4)); await page.waitForFunction(() => allSlides[4].dataset.sdFrameSteps != null); await page.waitForTimeout(500);
  await page.keyboard.press('PageDown'); await page.waitForTimeout(100); assert.equal(await at(page), '4.0');
  const times = await page.frames().find((f) => f.url().includes('venn')).evaluate(() => document.getAnimations().filter((a) => a.effect.getComputedTiming().endTime !== Infinity).map((a) => a.currentTime));
  assert.ok(times.every((t) => t >= 8999), 'frame jumped to its final frame: ' + times.slice(0, 4));
  await page.keyboard.press('PageDown'); assert.equal(await at(page), '5.0');
  assert.deepEqual(page.errors, []); await context.close();
});

test('?beats=skip and hand-written steps keep one press = one beat', async () => {
  const { page, context } = await deckPage(b, { sections: MODULE_TALK, agenda: null });
  await page.goto(srv.url + '?beats=skip#3'); await page.waitForTimeout(400);
  await page.keyboard.press('PageDown'); assert.equal(await at(page), '3.1');
  await context.close();
});

test('reload keeps the slide, the step and the clock; a paused clock stays paused', async () => {
  const { page, context } = await deckPage(b, { sections: MODULE_TALK, agenda: null });
  await page.goto(srv.url); await page.keyboard.press('ArrowRight'); await page.evaluate(() => { goTo(3); forward(); forward(); forward(); _talkStartTime -= 754e3; stageChanged(); });
  await page.waitForTimeout(200); const before = await at(page); assert.notEqual(before, '3.0');
  await page.reload(); await page.waitForTimeout(500);
  assert.equal(await at(page), before);
  const el = await page.evaluate(() => talkElapsed()); assert.ok(el > 750 && el < 765, 'elapsed ' + el);
  await page.evaluate(() => talkPause()); await page.waitForTimeout(100); const p1 = await page.evaluate(() => talkElapsed());
  await page.reload(); await page.waitForTimeout(700);
  assert.ok(Math.abs(await page.evaluate(() => talkElapsed()) - p1) < .1);
  assert.equal(await page.evaluate(() => document.getElementById('sd-resume')), null);
  await context.close();
});

test('a reload in the same instant as a press loses neither the slide nor the clock', async () => {
  const { context, page } = await deckPage(b, { sections: MODULE_TALK }); await page.goto(srv.url);
  // The address changes at once, the saved state a tick later. Leave in between: the two have to agree or nothing is restored.
  const saved = await page.evaluate(() => { goTo(2); goTo(3); dispatchEvent(new PageTransitionEvent('pagehide')); return JSON.parse(sessionStorage.getItem(_liveKey)).slide; });
  assert.equal(saved, 3); await context.close();
});

test('remote commands can arrive before the curtain state reaches the phone', async () => {
  const { page, context } = await deckPage(b);
  await page.goto(srv.url + '?beats=skip#3');
  await page.evaluate(() => { stageCommand('black'); stageCommand('next'); stageCommand('next'); });
  assert.equal(await blank(page), ''); assert.equal(await at(page), '3.0');
  await page.evaluate(() => { stageCommand('white'); stageCommand('prev'); stageCommand('next'); });
  assert.equal(await blank(page), ''); assert.equal(await at(page), '4.0');
  assert.deepEqual(page.errors, []); await context.close();
});

test('a reload keeps a blacked-out screen black, and the next press lifts it; a resumed crash shows the slide', async () => {
  const { page, context } = await deckPage(b);
  await page.goto(srv.url); await page.keyboard.press('b'); await page.waitForTimeout(100);  // before the talk has started
  await page.reload(); await page.waitForTimeout(300); assert.equal(await blank(page), 'black');
  await page.keyboard.press('PageDown'); assert.equal(await blank(page), ''); assert.equal(await at(page), '1.0');
  await page.reload(); await page.waitForTimeout(300); assert.equal(await blank(page), '', 'a lifted curtain stays lifted');
  await page.evaluate(() => { goTo(2); goTo(9); }); await page.keyboard.press('w'); await page.waitForTimeout(100);
  await page.reload(); await page.waitForTimeout(300); assert.equal(await blank(page), 'white'); assert.equal(await at(page), '9.0');
  await page.close(); const p2 = await context.newPage(); await p2.goto(srv.url); await p2.click('#sd-resume .yes');
  assert.equal(await at(p2), '9.0'); assert.equal(await blank(p2), '');
  assert.deepEqual(page.errors, []); await context.close();
});

test('a video that starts behind the curtain waits for the slide', async () => {
  const { page, context } = await deckPage(b);
  await page.goto(srv.url + '#5'); await page.waitForTimeout(300); await page.keyboard.press('b');
  await page.evaluate(async () => { const v = document.createElement('video'); v.muted = true; v.srcObject = document.createElement('canvas').captureStream(5); allSlides[current].appendChild(v); window.v = v; v.play().catch(() => {}); });
  await page.waitForTimeout(200); assert.equal(await page.evaluate(() => v.paused), true);
  await page.keyboard.press('PageDown'); await page.waitForTimeout(200); assert.equal(await page.evaluate(() => v.paused), false); await context.close();
});

test('after a crash the next open offers the talk back, and only a click takes it', async () => {
  const { page, context } = await deckPage(b);
  await page.goto(srv.url); await page.keyboard.press('ArrowRight'); await page.evaluate(() => { goTo(9); _talkStartTime -= 600e3; stageChanged(); }); await page.waitForTimeout(150);
  await page.close();
  const p2 = await context.newPage(); await p2.goto(srv.url); await p2.waitForTimeout(400);
  assert.equal(await at(p2), '1.0'); assert.match(await p2.textContent('#sd-resume .yes'), /slide 9 · 10:0/);
  await shot(p2, 'stage-resume.png');
  await p2.click('#sd-resume .yes'); assert.equal(await at(p2), '9.0'); assert.ok(await p2.evaluate(() => talkElapsed()) > 599);
  assert.equal(await p2.$('#sd-resume'), null);
  await p2.close(); const p3 = await context.newPage(); await p3.goto(srv.url); await p3.waitForTimeout(300);
  await p3.keyboard.press('ArrowRight'); await p3.waitForTimeout(100);
  assert.equal(await p3.$('#sd-resume'), null, 'starting over dismisses the offer'); await context.close();
});

test('a crashed talk is still offered after a reload, and another tab cannot erase a paused one', async () => {
  const { page, context } = await deckPage(b);
  await page.goto(srv.url); await page.evaluate(() => { goTo(2); goTo(9); }); await page.waitForTimeout(150); await page.close();
  const p2 = await context.newPage(); await p2.goto(srv.url); await p2.waitForSelector('#sd-resume');
  await p2.reload(); await p2.waitForSelector('#sd-resume', { timeout: 3000 });
  await p2.click('#sd-resume .yes'); assert.equal(await at(p2), '9.0');
  await p2.evaluate(() => talkPause()); await p2.waitForTimeout(100);
  const p3 = await context.newPage(); await p3.goto(srv.url); await p3.waitForTimeout(300); await p3.close();
  assert.equal(await p2.evaluate(() => JSON.parse(localStorage.getItem(_liveKey))?.slide), 9);
  await p2.evaluate(() => talkReset()); await p2.waitForTimeout(100);
  assert.equal(await p2.evaluate(() => localStorage.getItem(_liveKey)), null, 'Reset still clears it'); await context.close();
});

test('behind a blackout nothing advances and nothing opens', async () => {
  const { page, context } = await deckPage(b);
  await page.goto(srv.url + '#5'); await page.waitForTimeout(200);
  await page.keyboard.press('b'); await page.mouse.dblclick(960, 540); await page.waitForTimeout(100);
  assert.equal(await blank(page), ''); assert.equal(await page.evaluate(() => current), 5, 'a double-click lifts the curtain and stops there');
  await page.waitForTimeout(800); await page.mouse.dblclick(960, 540); assert.notEqual(await page.evaluate(() => current), 5, 'the next one advances');
  for (const k of ['/', 'Control+f', 'End']) {
    await page.evaluate(() => goTo(5)); await page.keyboard.press('b'); assert.equal(await blank(page), 'black');
    await page.keyboard.press(k); assert.equal(await blank(page), '', k); assert.equal(await page.evaluate(() => current), 5, k);
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'BODY', k + ' opened something');
  }
  await context.close();
});

test('keys survive a step that throws and a field left focused on another slide', async () => {
  const { page, context } = await deckPage(b);
  await page.goto(srv.url + '#0'); await page.waitForTimeout(200);
  await page.evaluate(() => { document.getElementById('cfg-ph').focus(); goTo(5); });  // as the presenter window or a phone does
  await page.keyboard.press('b'); assert.equal(await blank(page), 'black'); await page.keyboard.press('b');
  await page.evaluate(() => { slideSteps.set(allSlides[5], { current: 0, steps: [() => { throw new Error('boom'); }] }); });
  await page.keyboard.press('PageDown'); assert.equal(await at(page), '5.1');
  await page.keyboard.press('PageDown'); assert.equal(await page.evaluate(() => current), 6); await context.close();
});

test('a resting cursor hides in presentation mode and comes back on movement', async () => {
  const { page, context } = await deckPage(b);
  await page.goto(srv.url); await page.mouse.move(400, 400); await page.waitForTimeout(2700);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.slide.active')).cursor), 'none');
  await page.mouse.move(420, 400); assert.notEqual(await page.evaluate(() => getComputedStyle(document.querySelector('.slide.active')).cursor), 'none');
  await context.close();
});

test('print, shot and edit modes stay out of the way', async () => {
  const { page, context } = await deckPage(b);
  for (const q of ['?print', '?shot=5', '?edit#5']) {
    await page.goto(srv.url + q); await page.waitForTimeout(300); await page.keyboard.press('b');
    assert.equal(await blank(page), '', q); assert.equal(await page.$('#sd-resume'), null);
  }
  assert.deepEqual(page.errors, []); await context.close();
});
