// Play the hat-cam in headless Edge, in real time, at a few moments of the night, and check that the
// player shows what feedAt() schedules: the right clip, at the right offset (1×), cut on time, with the
// PRIVACY · INTERIOR tag exactly when the plan says. Drives Edge over the DevTools protocol (videos must
// really play, which --dump-dom with virtual time cannot show).
// Usage: node tools/camprobe.mjs [--secs=20] [--at=2026-12-24T15:12:20Z,...]
// Serves dist/ itself: an instrumented copy of index.html (in the OS temp dir) points <base> at dist/,
// so feed/<clip>.mp4 resolves to dist/feed/.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(process.argv.slice(2).map(a => { const m = a.match(/^--([^=]+)(?:=(.*))?$/); return m ? [m[1], m[2] ?? true] : [a, true]; }));
const EDGE = process.env.EDGE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const SECS = +(args.secs || 20);
const SITES = (args.at || [
  '2026-12-24T13:05:15Z',   // Sydney: cruise → land on the real arrival → dismount
  '2026-12-24T15:12:20Z',   // Tokyo 15:12
  '2026-12-24T16:00:40Z',   // a dense UTC+8 stretch
  '2026-12-24T22:36:52Z',   // Kraków: enter → the blur ramps in → inside
  '2026-12-25T06:15:15Z',   // Oaxaca
].join(',')).split(',');

const dir = join(tmpdir(), 'santa-camprobe'); mkdirSync(dir, { recursive: true });
const html = readFileSync(join(root, 'dist', 'index.html'), 'utf8');
const file = join(dir, 'camprobe.html');
writeFileSync(file, html.replace('<head>', `<head><base href="${pathToFileURL(join(root, 'dist')).href}/">`));

const port = 9300 + Math.floor(Math.random() * 500);
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${join(dir, 'profile')}`, '--no-first-run',
  '--autoplay-policy=no-user-gesture-required', '--allow-file-access-from-files', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const quit = code => { spawnSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore' }); process.exit(code); };   // Edge's whole process tree
let target;
for (let i = 0; i < 50 && !target; i++) {
  await sleep(200);
  try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page'); } catch { /* not up yet */ }
}
if (!target) { console.error('Edge did not start'); quit(2); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r, { once: true }));
let id = 0;
const waiting = new Map(), logs = [];
ws.addEventListener('message', e => {
  const m = JSON.parse(e.data);
  if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') logs.push('uncaught: ' + m.params.exceptionDetails.exception?.description?.slice(0, 200));
  if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) logs.push(m.params.type + ': ' + m.params.args.map(a => a.value ?? a.description).join(' ').slice(0, 200));
});
const send = (method, params = {}) => new Promise(r => { const k = ++id; waiting.set(k, r); ws.send(JSON.stringify({ id: k, method, params })); });
const evaluate = async expr => (await send('Runtime.evaluate', { expression: expr, returnByValue: true })).result?.result?.value;
await send('Runtime.enable');
await send('Page.enable');

const SAMPLE = `(() => {
  const w = document.getElementById('camwrap'), on = [...document.querySelectorAll('.camvid.is-on')];
  const v = on[0];
  return { want: w.dataset.want || '', flipOn: v ? v.classList.contains('is-flip') : false, shown: v ? v.dataset.clip : '', ct: v ? v.currentTime : -1, paused: v ? v.paused : true, nOn: on.length,
    tag: !document.getElementById('cam-privacy').hasAttribute('hidden'), cap: document.getElementById('cam-caption').textContent,
    clock: document.getElementById('cam-clock').textContent, note: document.getElementById('cam-note').hidden ? '' : document.getElementById('cam-note').textContent };
})()`;

let failed = 0;
for (const at of SITES) {
  logs.length = 0;
  if (args.profile) { await send('Profiler.enable'); await send('Profiler.setSamplingInterval', { interval: 1000 }); await send('Profiler.start'); }
  await send('Page.navigate', { url: pathToFileURL(file).href + `?t=${at}&view=cam&mode=preview&speed=1&play=1` });
  if (args.profile) {   // --profile: where the page's main thread goes in its first 10 s (self time by function)
    await sleep(10000);
    const { nodes } = (await send('Profiler.stop')).result.profile;
    const self = new Map();
    let total = 0;
    for (const n of nodes) {
      const ms = (n.hitCount || 0) * 1;   // 1 ms sampling
      total += ms;
      const f = n.callFrame, k = `${f.functionName || '(anon)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}`;
      self.set(k, (self.get(k) || 0) + ms);
    }
    console.log(`\nprofile ${at}: ${total} ms sampled`);
    for (const [k, ms] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  ${String(ms).padStart(6)} ms  ${k}`);
    continue;
  }
  await sleep(2500);
  const rows = [];
  const t0 = Date.now();
  while (Date.now() - t0 < SECS * 1000) { rows.push({ ms: Date.now() - t0, ...(await evaluate(SAMPLE)) }); await sleep(100); }
  // a cut is "on time" when the shown clip catches up with the wanted one within 300 ms
  let lastWant = '', changedAt = 0, late = 0, maxLag = 0, drift = [], tagBad = 0, flipBad = 0, cuts = [];
  for (const r of rows) {
    const [clip, off, pv, fl] = r.want.split('@');
    if (r.shown === clip && r.ms - changedAt > 300 && r.flipOn !== (fl === '1')) flipBad++;
    if (clip !== lastWant) { if (lastWant) cuts.push(`${r.clock.slice(11)} ${clip}`); lastWant = clip; changedAt = r.ms; }
    if (r.shown !== clip) { maxLag = Math.max(maxLag, r.ms - changedAt); if (r.ms - changedAt > 300) late++; }
    else if (r.ms - changedAt > 300) drift.push(Math.abs(r.ct - +off));
    if (r.tag !== (pv === '1')) tagBad++;
  }
  drift.sort((a, b) => a - b);
  const p95 = drift.length ? drift[Math.floor(drift.length * 0.95)] : NaN;
  // the player's own record of each cut (want → reveal, page clock), so a stalled probe can't fake a lag
  const pc = (await evaluate(`JSON.stringify(document.getElementById('camwrap').camCuts || [])`)) || '[]';
  const own = JSON.parse(pc);
  const first = own[0], later = own.slice(1);
  const gap = Math.max(...rows.slice(1).map((r, i) => r.ms - rows[i].ms));
  const stalls = rows.slice(1).map((r, i) => [rows[i].ms, r.ms - rows[i].ms]).filter(([, d]) => d > 400).map(([m, d]) => `${(m / 1000).toFixed(1)}s+${d}`);
  const why = [];
  if (later.some(c => c.lag == null || c.lag > 300)) why.push('late cut');
  if (p95 >= 0.35) why.push('drift');
  if (tagBad) why.push('privacy tag');
  if (flipBad) why.push(`${flipBad} samples mirrored wrong`);
  if (!rows.every(r => r.nOn === 1)) why.push(`${rows.filter(r => r.nOn !== 1).length} samples with ${[...new Set(rows.map(r => r.nOn))]} videos on`);
  if (rows.some(r => r.note)) why.push('note: ' + rows.find(r => r.note).note);
  if (logs.length) why.push('console');
  const ok = !why.length;
  if (!ok) failed++;
  console.log(`\n${ok ? 'ok  ' : 'FAIL'} ${at}  ${rows.length} samples (max gap ${gap} ms; stalls ${stalls.join(" ") || "none"}) · sampled lag max ${maxLag} ms (${late} late samples) · drift p95 ${p95.toFixed(3)} s · tag mismatches ${tagBad}${why.length ? ' · why: ' + why.join(', ') : ''}`);
  console.log(`     player cuts: first ${first ? `${first.clip} ${first.lag ?? 'never'} ms (cold load)` : '-'}; later ${later.map(c => `${c.clip.replace(/^[a-z]+_/, '')}${c.pre ? '*' : ''} rs${c.rs} @${c.off}s ${c.lag ?? 'never'}ms`).join(', ') || '-'}  (* = preloaded)`);
  console.log(`     caption: ${rows.at(-1).cap}${rows.at(-1).note ? ' · note: ' + rows.at(-1).note : ''}`);
  console.log(`     start: ${rows[0].clock} ${rows[0].want.split('@')[0]}`);
  for (const c of cuts) console.log(`     cut ${c}`);
  if (logs.length) console.log('     console: ' + logs.slice(0, 4).join(' | '));
}
ws.close();
quit(failed ? 1 : 0);
