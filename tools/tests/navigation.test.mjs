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
function navigation(CUTS=[]) {
  const listeners = new Map(), elements = new Map(), timers = new Map(), hashes = [];
  let serial = 0;
  function element() {
    const classes = new Set();
    return {dataset:{}, style:{}, classList:{add:k=>classes.add(k), remove:k=>classes.delete(k),
      contains:k=>classes.has(k)}, querySelectorAll:()=>[], addEventListener() {}};
  }
  const slides = Array.from({length:5}, element), steps = new Map();
  const context = vm.createContext({
    URLSearchParams,SECTIONS:[],CUTS,allSlides:slides, slideSteps:steps, _stageMode:true, location:{hash:'',pathname:'/talk'}, history:{replaceState(state, title, hash) {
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

test('an untitled slide is named by the index deep links and the deck HUD use', () => {
  const n=navigation();  // the presenter window's own numbering is checked in presenter.browser.mjs
  n.slides.forEach(s=>s.querySelector=()=>null);
  n.run(block('function getSlideTitle(idx)', '// Toggle inline notes'));
  assert.equal(n.run('getSlideTitle(0)'),'Slide 0');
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

function liveDeck() {
  const n=navigation([{id:'short'}]), c=n.context;
  n.slides[0].dataset.hidden='1';
  n.slides.forEach((s,i)=>s.title='Page '+i);
  const saved=new Map();
  Object.assign(c,{_stageMode:true,_sdBooted:true,_params:new URLSearchParams(),_talkStartTime:null,_talkPausedAt:null,
    _timerInterval:null,_talkFrom:1,_slideEl:0,_slideAt:-1,SECTIONS:[{}],deck:{querySelector:()=>null},
    getSlideTitle:i=>n.slides[i].title,stageChanged(){},stageState:()=>({slide:n.run('current'),blank:c._sdBlank}),
    sessionStorage:{getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)},localStorage:{getItem:()=>null,setItem(){}},
    performance:{getEntriesByType:()=>[{type:'reload'}]},setBlank:v=>c._sdBlank=v,setInterval(){},clearInterval(){},
    talkTarget:()=>0,talkElapsed:()=>n.run('(Date.now()-_talkStartTime)/1000'),updateTimers(){}});
  n.run(block('const _runsKey=', 'document.addEventListener(\'sd:stage\',markRun'));
  n.run(block('const _liveKey=', '// ── Keep'));
  n.reload=()=>n.run('{'+block('  const _hasHash=!!location.hash.replace', '// ?preview:'));
  return n;
}

test('reload follows the title, respects cuts and keeps the curtain even past the new end', () => {
  const old=liveDeck();
  old.run("goTo(4);window._sdBlank='black';_saveLive()");
  for(const mode of ['moved','cut','removed','shorter','legacy']) {
    const n=liveDeck();
    const d=JSON.parse(old.context.sessionStorage.getItem('sd-live:/talk'));
    if(mode==='moved') [n.slides[2],n.slides[4]]=[n.slides[4],n.slides[2]];
    if(mode==='cut') {n.slides[4].dataset={type:'lesson',section:'0'}; n.context.SECTIONS[0].only='long';}
    if(mode==='removed') n.slides[4].title='Replacement';
    if(mode==='shorter') {n.slides.pop(); n.run('total--');}
    if(mode==='legacy') {delete d.key; delete d.skipped;}
    n.context.location.hash='#4';
    n.context.sessionStorage.setItem('sd-live:/talk',JSON.stringify(d));
    n.reload();
    assert.equal(n.run('current'),mode==='moved'?2:mode==='legacy'?4:3,mode);
    assert.equal(n.context._sdBlank,'black',mode);
  }
});

test('settings cannot skip the only visible slide', () => {
  const n=liveDeck();
  n.run('toggleSkip(2);toggleSkip(3);toggleSkip(4);goTo(0);toggleSkip(1)');
  assert.equal(n.slides[1].dataset.hidden,undefined);
});

test('a cut and hand skips can leave just the cover on reload or after an edit', () => {
  const old=liveDeck();
  old.context.SECTIONS[0].only='long';
  old.slides[2].dataset={type:'lesson',section:'0'};
  old.run("_cuts.push({id:'short'});applyCut('short');toggleSkip(3);toggleSkip(4);_saveLive()");
  for(const edit of [false,true]){
    const n=liveDeck();
    n.slides[2].dataset={type:'lesson',section:'0'};
    n.context.SECTIONS[0].only='long';
    if(edit)n.slides[1].title='New cover';
    n.context.sessionStorage=old.context.sessionStorage;
    n.run("_cuts.push({id:'short'})");
    n.reload(); n.run('goNext()');
    assert.equal(n.run('current'),1);
    assert.equal(n.slides[2].dataset.cut,'1');
    n.run("applyCut('short');goNext()");
    assert.equal(n.run('current'),1);
  }
});

test('only a fast repeat of the command that cleared the curtain is swallowed', () => {
  const n=navigation();
  let now=1000;
  Object.assign(n.context,{performance:{now:()=>now},stageChanged(){},setBlank:b=>n.context._sdBlank=b,
    toggleBlank:b=>n.context._sdBlank=b});
  n.run(block('function sendNotesUpdate()',"addEventListener('message',"));
  n.run("goTo(3);stageCommand('black');stageCommand('next');stageCommand('next')");
  assert.equal(n.context._sdBlank,'');
  assert.equal(n.run('current'),3);
  now+=701; n.run("stageCommand('next')");
  assert.equal(n.run('current'),4);
  n.run("stageCommand('white');stageCommand('prev');stageCommand('prev');stageCommand('next')");
  assert.equal(n.run('current'),4);
  n.run("stageCommand('prev');stageCommand('prev')");
  assert.equal(n.run('current'),2);
});

test('Demo, Demo and Demo #2 have separate keys for reload and skips', () => {
  const n=liveDeck();
  [1,2,3].forEach(i=>{n.slides[i].dataset.type='case';n.slides[i].title=i===3?'Demo #2':'Demo';});
  n.run("toggleSkip(2);goTo(3);setBlank('black');_saveLive()");
  n.reload();
  assert.equal(n.run('current'),3);
  assert.equal(n.slides[2].dataset.hidden,'1');
  assert.equal(n.context._sdBlank,'black');
  assert.equal(n.run('new Set(slideKeys()).size'),5);
});

test('Resume shows the same slide it opens after a move or removal', () => {
  const old=liveDeck();
  old.run('_talkStartTime=Date.now()-5000;toggleSkip(2);goTo(3);_saveLive()');
  for(const moved of [true,false]){
    const n=liveDeck(), c=n.context, el={}, handlers={};
    if(moved)[n.slides[3],n.slides[4]]=[n.slides[4],n.slides[3]];
    else n.slides[3].title='Replacement';
    c.document.createElement=()=>Object.assign(el,{remove(){},querySelector:k=>({addEventListener:(_,f)=>handlers[k]=f})});
    c.document.body.appendChild=()=>{}; c.document.removeEventListener=()=>{};
    c.localStorage=old.context.sessionStorage;c.fmtTime=String;
    n.run('bootResume()');
    assert.equal(n.run('current'),1);
    handlers['.yes']({stopPropagation(){}});
    assert.equal(n.run('current'),moved?4:1);
    assert.ok(el.innerHTML.includes('Resume at slide '+n.run('current')+' '),el.innerHTML);
  }
});

test('a one second rollback keeps the saved clock, slide and curtain', () => {
  for(const paused of [false,true]){
    const n=liveDeck(),c=n.context;
    let now=1700000000000;
    c.Date={now:()=>now};
    n.run("goTo(4);setBlank('white');_talkStartTime=Date.now()-30000");
    if(paused)n.run('_talkPausedAt=Date.now()-5000');
    n.run('_saveLive();goTo(1);_talkStartTime=_talkPausedAt=null;setBlank("")');
    c.location.hash='#4';
    now-=1000;
    n.reload();
    assert.equal(n.run('current'),4);
    assert.equal(c._sdBlank,'white');
    assert.equal(n.run('((_talkPausedAt||Date.now())-_talkStartTime)/1000'),paused?25:30);
    now+=2000;
    assert.equal(n.run('((_talkPausedAt||Date.now())-_talkStartTime)/1000'),paused?25:32);
  }
});

test('full-screen case titles follow the overlay when cases trade places', () => {
  const n=liveDeck();
  n.slides.forEach((s,i)=>s.querySelector=sel=>sel.includes('.full-overlay h2')&&[2,3].includes(i)?{textContent:'Film '+i}:null);
  n.run(block('function getSlideTitle(idx)', '// Toggle inline notes'));
  n.run('goTo(3);_saveLive()');
  [n.slides[2],n.slides[3]]=[n.slides[3],n.slides[2]];
  n.reload();
  assert.equal(n.run('current'),2);
  assert.equal(n.run('getSlideTitle(current)'),'Film 3');
});

test('manual skips follow edits and a number-only save still skips by index', () => {
  const old=liveDeck();
  old.run("toggleSkip(2);goTo(4);window._sdBlank='white';_saveLive()");
  const saved=JSON.parse(old.context.sessionStorage.getItem('sd-live:/talk'));
  for(const legacy of [false,true]) {
    const n=liveDeck(), d={...saved};
    if(legacy) {delete d.key;delete d.skipped;}
    else [n.slides[2],n.slides[3]]=[n.slides[3],n.slides[2]];
    n.context.sessionStorage.setItem('sd-live:/talk',JSON.stringify(d));
    n.reload(); n.run('goPrev()');
    assert.equal(n.run('current'),legacy?3:2);
    assert.equal(n.context._sdBlank,'white');
  }
});

test('hashes skip hidden slides while deliberate jumps still work', () => {
  const n=navigation();
  n.slides[3].dataset.hidden='1';
  n.context.location.hash='#3'; n.run('goToFromHash()');
  assert.equal(n.run('current'),2);
  n.run('goTo(3)'); assert.equal(n.run('current'),3);
});

test('phone drops commands during loss until a fresh state, even after deck metadata', () => {
  const sent=[], classes=new Set();
  const c=vm.createContext({remote:true,navigator:{},AbortSignal:{},setInterval(){},
    document:{body:{classList:{add:k=>classes.add(k),remove:k=>classes.delete(k),contains:k=>classes.has(k)}}},
    fetch:(url,o)=>{sent.push(JSON.parse(o.body).cmd);return Promise.resolve({ok:true});}});
  vm.runInContext(block('  const $=i=>document.getElementById(i),D=', '// ── previews:')+
    block('  function got(d){','    if(d.type===\'deck\')')+
    "if(d.type==='state')S=d;} D.slides=[{}];",c);
  vm.runInContext("got({type:'state'});lose();cmd('next');got({type:'deck'});cmd('prev');got({type:'state'});cmd('next')",c);
  assert.deepEqual(sent,['next']);
  sent.length=0;
  vm.runInContext("got({type:'state',blank:'white'});cmd('next');got({type:'state',blank:''});cmd('next')",c);
  vm.runInContext("got({type:'state',blank:'white'});cmd('prev');cmd('next')",c);
  assert.deepEqual(sent,['next','next','prev','next']);
});

test('damaged hidden lists and impossible times cannot trap navigation or poison the clock', () => {
  const n=liveDeck();
  n.run('goTo(3);_saveLive()');
  const d=JSON.parse(n.context.sessionStorage.getItem('sd-live:/talk'));
  for(const hid of [[0,1,2,3,4],[0,2,-2],[0,2,20],[0,2,2],[0,2,'3'],[0,3]]) {
    n.context.bad={...d,hid};
    n.run('_applyLive(bad)');
    assert.equal(n.slides[2].dataset.hidden,undefined);
    assert.equal(n.run('current'),3);
    assert.equal(n.slides[0].dataset.hidden,'1');
  }
  for(const start of ['bad',-1,Date.now()+60000]) {
    n.context.sessionStorage.setItem('sd-live:/talk',JSON.stringify({...d,start}));
    n.run('bootResume()');
    assert.equal(n.run('_talkStartTime'),null);
  }
  n.context.sessionStorage.setItem('sd-live:/talk',JSON.stringify({...d,start:d.ts-10000,pausedAt:d.ts-1000,
    slideEl:20,cutMin:'bad',run:{id:d.ts,el:-1,at:'old'}}));
  n.run('bootResume()');
  assert.equal(n.run('_talkPausedAt'),d.ts-1000);
  assert.equal(n.run('_slideEl'),0);
  assert.equal(n.run('_cutMin'),0);
  assert.equal(n.run('_run'),null);
});

test('reload before a run qualifies keeps all three 30 second slides', () => {
  const n=liveDeck();
  const runs=new Map();
  let now=1700000000000;
  n.context.Date={now:()=>now};
  n.context.localStorage={getItem:k=>runs.get(k),setItem:(k,v)=>runs.set(k,v)};
  n.run('_talkStartTime=Date.now();markRun()');
  now+=30000; n.run('markRun();_saveLive()');
  assert.equal(n.run('readRuns().length'),0);
  const r=liveDeck();
  r.context.Date=n.context.Date;
  r.context.localStorage=n.context.localStorage;
  r.context.sessionStorage=n.context.sessionStorage;
  r.run('bootResume();goTo(2);markRun()');
  now+=30000; r.run('markRun();goTo(3);markRun()');
  now+=30000; r.run('markRun()');
  assert.equal(r.run('readRuns().length'),1);
  for(const sec of r.run('Object.values(readRuns()[0].secs)')) assert.ok(Math.abs(sec-30)<1,sec);
});

async function exportWithFakeFiles() {
  const page='https://slides.test/index.html', photo='images/My%20photo.png?v=1';
  const files=new Map([[page,'<head></head>IFRAME:local.html" "images/Other%20photo.png?v=2"'],
    [new URL('images/Other%20photo.png?v=2',page).href,'other'],
    ['https://slides.test/local.html','<head></head><img src="https://media.test/a.png">'],
    ['https://media.test/a.png','image'],[new URL(photo,page).href,'photo']]);
  const blobs=new Map();
  class FakeURL extends URL {
    static createObjectURL(blob) {const key='blob:'+blobs.size;blobs.set(key,blob);return key;}
  }
  const c=vm.createContext({location:{href:page},URL:FakeURL,Blob,atob,SD:{modules:{}},localStorage:{getItem:()=>null},
    document:{baseURI:'file:///talk/index.html',querySelectorAll:()=>[{getAttribute:()=>photo}]},
    performance:{getEntriesByType:()=>[]},MutationObserver:class {observe(){}},
    FileReader:class {readAsDataURL(){this.result='data:image/png;base64,QQ==';this.onload();}},
    fetch:async u=>({ok:files.has(u),text:()=>files.get(u),blob:()=>new Blob([files.get(u)])})});
  c.window=c;
  const out=await vm.runInContext(block('async function buildStandalone(', 'function openExportModal(')+'buildStandalone()',c);
  const shim=(await out.blob.text()).match(/<script id="sd-inline">([\s\S]*?)<\/script>/)[1];
  vm.runInContext(shim,c);
  return {out,asset:c.SD_ASSET,photo,blobs};
}

test('one file embeds a remote frame image or reports its address', async () => {
  const {out,asset,blobs}=await exportWithFakeFiles();
  const url=asset('local.html');
  assert.match(url,/^blob:/);
  const frame=await blobs.get(url).text();
  assert.ok(frame.includes('data:image/png')||out.remote.includes('https://media.test/a.png'));
});

test('one file finds late encoded paths with their query and preserves fragments', async () => {
  const {asset,photo}=await exportWithFakeFiles();
  assert.match(asset(photo+'#detail'),/^blob:.*#detail$/);
  assert.equal(asset('./images/My photo.png?v=1'),asset(photo));
  assert.match(asset('images/Other%20photo.png?v=2'),/^blob:/);
});
