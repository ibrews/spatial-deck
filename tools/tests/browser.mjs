// Shared setup for the *.browser.mjs tests: a real Chromium, a real server, a deck whose slides the test chooses.
// Needs playwright, or PLAYWRIGHT_CORE=/abs/node_modules/playwright-core plus CHROME_BIN (same rules as sweep_deck.mjs).
//   node --test tools/tests/*.browser.mjs          SD_SHOTS=/dir saves screenshots along the way
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const req = createRequire(import.meta.url);

async function chromium() {
  try { return [(await import('playwright')).chromium, process.env.CHROME_BIN]; } catch { /* fall through */ }
  const pw = [process.env.PLAYWRIGHT_CORE, path.join(os.homedir(), '.cache/spatial-deck/video-deps/node_modules/playwright-core')]
    .filter(Boolean).find((p) => existsSync(path.join(p, 'package.json')));
  if (!pw) throw new Error('browser tests need playwright, or PLAYWRIGHT_CORE=/abs/path/to/playwright-core');
  return [req(pw).chromium, process.env.CHROME_BIN];
}
export async function launch(opts = {}) { const [c, exe] = await chromium(); return c.launch({ executablePath: exe, ...opts }); }

export const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
export async function serve(dir = ROOT) {
  const port = await freePort();
  const proc = spawn('python3', [path.join(ROOT, 'tools/serve_deck.py'), '--port', String(port), '--dir', dir], { stdio: 'ignore' });
  const url = `http://localhost:${port}/`;
  for (let i = 0; ; i++) { try { await fetch(url + 'favicon.svg'); break; } catch (e) { if (i > 60) throw e; await new Promise((r) => setTimeout(r, 50)); } }
  return { url, stop: () => proc.kill() };
}

// Serve index.html with a different SECTIONS (and AGENDA, when given) so a test never depends on the sample talk.
export async function withSections(context, sections, agenda, cuts) {
  let html = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  if (sections) html = html.replace(/const SECTIONS = \[[\s\S]*?\n\];\n/, () => `const SECTIONS = ${JSON.stringify(sections)};\n`);
  if (agenda !== undefined) html = html.replace(/const AGENDA = \{[\s\S]*?\};\n/, () => `const AGENDA = ${JSON.stringify(agenda)};\n`);
  if (cuts) html = html.replace(/const AGENDA = \{/, () => `const CUTS = ${JSON.stringify(cuts)};\nconst AGENDA = {`);
  await context.route((u) => u.pathname === '/' || u.pathname === '/index.html', (r) => r.fulfill({ contentType: 'text/html', body: html }));
}
export const MODULE_TALK = [{ year: 'CH 1', accent: 'teal', lesson: { title: 'Modules', short: 'MODULES', tagline: 'x', tags: '' }, cases: [
  { use: 'core/intro-avatar', notes: 'Three clicks on this one.' },
  { use: 'core/venn', notes: 'Let it orbit.' },
  { title: 'Plain', subtitle: 's', img: '', bullets: ['one'], notes: 'Plain notes.' }] }];

// No test needs the internet; blocking it keeps runs fast and proves nothing on stage waits for it.
export async function deckPage(browser, opts = {}) {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, ...opts.context });
  await context.route((u) => !/^(localhost|127\.0\.0\.1)$/.test(u.hostname) && /^https?:$/.test(u.protocol), (r) => r.abort());
  if (opts.sections || opts.cuts || opts.agenda !== undefined) await withSections(context, opts.sections, opts.agenda, opts.cuts);
  const page = await context.newPage(); page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  return { context, page };
}
export const at = (page) => page.evaluate(() => { const s = slideSteps.get(allSlides[current]); return `${current}.${s ? s.current : 0}`; });
export async function shot(page, name) { const d = process.env.SD_SHOTS; if (d) { mkdirSync(d, { recursive: true }); await page.screenshot({ path: path.join(d, name) }); } }
