import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
function block(start, end) {
  const pos = html.indexOf(start), stop = html.indexOf(end, pos);
  assert.ok(pos >= 0 && stop > pos, 'production block ' + start);
  return html.slice(pos, stop);
}

// Exercise the shipped inline handlers. Fake only the DOM, history and clock they use.
function navigation() {
  const listeners = new Map(), elements = new Map(), timers = new Map(), hashes = [];
  let serial = 0;
  function element() {
    const classes = new Set();
    return {dataset:{}, style:{}, classList:{add:k=>classes.add(k), remove:k=>classes.delete(k),
      contains:k=>classes.has(k)}, querySelectorAll:()=>[], addEventListener() {}};
  }
  const slides = Array.from({length:5}, element), steps = new Map();
  const context = vm.createContext({
    allSlides:slides, slideSteps:steps, location:{hash:''}, history:{replaceState(state, title, hash) {
      context.location.hash = hash; hashes.push(hash);
    }}, document:{body:element(), getElementById(id) {
      if (!elements.has(id)) elements.set(id,element());
      return elements.get(id);
    }, addEventListener:(type, fn)=>listeners.set(type,fn)},
    addEventListener:(type,fn)=>listeners.set(type,fn), _killAllSfx() {}, _sdCfg:{transition:'slide'},
    SD:{completeCurrent:()=>false,replay:()=>true}, buildGrid() {}, playWhoosh() {}, setTimeout(fn) { timers.set(++serial,fn); return serial; },
    clearTimeout(id) { timers.delete(id); }
  });
  context.window = context;
  const run = script => vm.runInContext(script,context);
  run(block('let current=1,total=', '// Vertical Scroll Mode'));
  function key(key, overrides={}) {
    const event = {key,defaultPrevented:false,target:{closest:()=>false},
      preventDefault(){this.defaultPrevented=true;},...overrides};
    listeners.get('keydown')(event);
    return event.defaultPrevented;
  }
  return {context,run,key,slides,steps,hashes,timers,listeners};
}

test('zero-padded and invalid hashes, same-slide reveal and direction when wrapping', () => {
  const n = navigation();
  n.slides[2].dataset.hidden='1';
  const step = {current:0, steps:[()=>{}]};
  n.steps.set(n.slides[3], step);
  n.run('goNext(); advanceStep()');
  assert.equal(n.context.location.hash,'#3');
  n.listeners.get('hashchange')();
  assert.equal(step.current,1);
  for (const hash of ['#2tail','#0x1','#1.5','#-1','#5','#']) {
    n.context.location.hash=hash; n.run('goToFromHash()');
    assert.equal(n.run('current'),3);
    assert.equal(step.current,1);
  }
  for (const value of ['NaN','undefined','0.5','"4"']) n.run('goTo('+value+')');
  assert.equal(n.run('current'),3);
  n.context.location.hash='#00'; n.run('goToFromHash()');
  assert.equal(n.run('current'),0);
  n.context._loopDeck=true;  // ?loop: wrapping is opt-in
  n.run('goPrev()');
  assert.equal(n.run('direction'),-1);
  n.run('goNext()');
  assert.equal(n.run('direction'),1);
  assert.deepEqual(n.hashes,['#3','#0','#4','#0']);
});

test('the deck holds at both ends; hidden slides do not count as the end', () => {
  const n = navigation();
  n.slides[0].dataset.hidden='1'; n.slides[4].dataset.hidden='1';
  n.run('goPrev()'); assert.equal(n.run('current'),1);
  n.run('goTo(3)'); n.key('ArrowRight'); n.key('PageDown');
  assert.equal(n.run('current'),3);
  n.run('goTo(1)'); n.key('End');
  assert.equal(n.run('current'),3);
});

test('back undoes the last step before it leaves the slide', () => {
  const n = navigation(), log=[];
  n.steps.set(n.slides[2],{current:0,reset:()=>log.push('reset'),steps:[()=>log.push('a'),()=>log.push('b')]});
  n.run('goTo(2)'); log.length=0;
  n.key('ArrowRight'); n.key('ArrowRight'); n.key('ArrowLeft');
  assert.deepEqual(log,['a','b','reset','a']);
  assert.equal(n.run('current'),2);
  n.key('ArrowLeft'); n.key('ArrowLeft');
  assert.equal(n.run('current'),1);
});

test('rapid navigation cancels superseded animation cleanup', () => {
  const n = navigation();
  n.run('goTo(3)');
  const previous = n.run('transitionTimers.get(allSlides[1])');
  n.run('goTo(1)');
  assert.equal(n.timers.has(previous),false);
  assert.match(n.slides[1].style.animation,/InBwd/);
  n.timers.get(n.run('transitionTimers.get(allSlides[1])'))();
  assert.equal(n.slides[1].style.animation,'');
});

test('editing controls, modifier shortcuts, cycler arrows and touch buttons', () => {
  const n = navigation(), seen = [];
  n.context.openSearch=()=>seen.push('search');
  n.context._activeCycler={next:()=>seen.push('next'),prev:()=>seen.push('prev')};
  n.key('ArrowRight',{shiftKey:true}); n.key('ArrowLeft',{shiftKey:true}); n.key('f',{metaKey:true});
  assert.deepEqual(seen,['next','prev','search']);
  assert.equal(n.key('ArrowRight',{altKey:true}), false);
  assert.equal(n.key(' ',{target:{closest:s=>s.includes('button')}}), false);
  n.listeners.get('touchend')({target:{closest:s=>s.includes('button')}});
  assert.equal(n.run('current'),1);
  assert.equal(n.key('ArrowRight'), true);
  assert.equal(n.run('current'),2);
});

test('notes follow case identity after slides are reordered', () => {
  const n = navigation();
  n.context.SECTIONS=[{cases:[{notes:'First'},{notes:'Second'}]}];
  n.slides[1].dataset={type:'case',section:'0',caseIndex:'1'};
  n.run(block('function getSlideNotes(idx)', 'function getSlideTitle'));
  assert.equal(n.run('getSlideNotes(1)'), 'Second');
});

test('presenter counter uses the same indices as deep links and the deck HUD', () => {
  const n=navigation(), messages=[];
  Object.assign(n.context, {_notesCh:{postMessage:d=>messages.push(d)}, _notesWin:null, getSlideNotes:()=>''});
  n.slides.forEach(s=>s.querySelector=()=>null);
  n.run(block('function getSlideTitle(idx)', '// Toggle inline notes'));
  n.run(block('function sendNotesUpdate()', '// FEATURE: TALK DURATION ESTIMATOR'));
  n.run('goTo(0); sendNotesUpdate()');
  assert.equal(messages[0].slideNum,0);
  assert.equal(messages[0].title,'Slide 0');
  assert.equal(messages[0].total,n.slides.length-1);
});

test('a video finishes on its own ended state across repeated entries', () => {
  const video={tagName:'VIDEO',currentTime:0,ended:false,play:()=>Promise.resolve(),pause() {}};
  const ctx=vm.createContext({sources:[video,video],items:[{},{}],idx:0,phase:'revealing',enterDur:10,
    revealDur:10,exitDur:10,phaseStart:1,pulseAlpha:0,rafId:null,manualMode:false,
    ctx:{clearRect(){},save(){},restore(){},fillRect(){}},canvas:{style:{}},CW:100,CH:100,
    requestAnimationFrame:()=>1,drawPx(){},playBing(){},adaptCanvas(){},eo3:x=>x,ei2:x=>x});
  vm.runInContext(block('function tick(now){if(!phaseStart)', 'function start(){if(!rafId)'),ctx);
  for(let i=0;i<2;i++) {
    video.ended=false;
    vm.runInContext('phase="revealing";phaseStart=1;pulseAlpha=0;tick(20)',ctx);
    assert.equal(ctx.phase,'holding');
    video.ended=true;
    vm.runInContext('tick(21)',ctx);
    assert.equal(ctx.phase,'exiting');
  }
});

test('classic inline deck scripts parse without a browser', () => {
  let count=0;
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\b(?:src|type)\s*=/.test(m[1])) continue;
    new vm.Script(m[2]); count++;
  }
  assert.ok(count>=3);
});
