import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const tools = fileURLToPath(new URL('../',import.meta.url));
function fixture(t) {
  const dir=mkdtempSync(path.join(tmpdir(),'deck-lint-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  // A browser adapter returning measured results lets the real CLIs run offline.
  const adapter=path.join(dir,'driver');
  mkdirSync(adapter);
  writeFileSync(path.join(adapter,'package.json'),'{"main":"index.cjs"}');
  writeFileSync(path.join(adapter,'index.cjs'),`
    const fs = require('fs');
    exports.chromium = {launch: async () => ({close() {},newPage: async () => ({
      on() {}, goto(url) {fs.appendFileSync(process.env.URL_LOG,url+'\\n');},
      waitForTimeout() {},addStyleTag() {}, evaluate(fn) {
        const code = String(fn);
        if(code.includes('fontSeen')) return {slides: Number(process.env.COUNT), look:'sheet', tells:{}};
        if(code.includes('radial-glow-bg')) return {};
        return 0;
      }
    })})};`);
  const log=path.join(dir,'urls.txt');
  function cli(tool,args,count=0) {
    return spawnSync(process.execPath,[path.join(tools,tool+'.mjs'),...args],{encoding:'utf8',
      env:{...process.env,PLAYWRIGHT_CORE:adapter,URL_LOG:log,COUNT:String(count)},timeout:8000});
  }
  return {dir,cli,urls:()=>readFileSync(log,'utf8').trim().split('\n').map(s=>new URL(s))};
}

test('look lint validates its limit and treats an empty deck as a failure', t => {
  const f=fixture(t), html=path.join(f.dir,'deck #1.html');
  for(const max of ['abc','-1','1.5']) assert.equal(f.cli('lint_look',[html,'--max',max]).status,2);
  const empty=f.cli('lint_look',[html,'--look','a&b','--query','theme=sheet']);
  assert.equal(empty.status,1,empty.stderr);
  assert.match(empty.stdout,/FAIL \(page errors\)/);
  assert.doesNotMatch(empty.stdout,/^ok$/m);
  const [print,shot]=f.urls();
  assert.equal(fileURLToPath(print),html);
  assert.equal(print.searchParams.get('look'),'a&b');
  assert.equal(print.searchParams.get('theme'),'sheet');
  assert.ok(print.searchParams.has('print'));
  assert.equal(shot.searchParams.get('shot'),'1');
  assert.equal(f.cli('lint_look',[html],1).status,0);
});

test('sweep validates output and dimensions before cleanup and fails a zero-slide page', t => {
  const f=fixture(t), dest=path.join(f.dir,'results'), url='file:///talk.html?edit#2';
  for(const args of [['1','1','x/../y'],['0','1'],['1','NaN']]) {
    assert.equal(f.cli('sweep_deck',[url,dest,...args]).status,2);
    assert.ok(!existsSync(dest));
  }
  const empty=f.cli('sweep_deck',[url,dest,'320','200','test','--steps']);
  assert.equal(empty.status,1,empty.stderr);
  const report=JSON.parse(readFileSync(path.join(dest,'deck-test-report.json'),'utf8'));
  assert.deepEqual(report.failedBecause,['no slides found']);
  const [loaded]=f.urls();
  assert.equal(loaded.hash,'#2');
  for(const key of ['edit','view','reduced']) assert.ok(loaded.searchParams.has(key),key);
});
