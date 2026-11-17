import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRoute } from '../src/engine.mjs';
import { KITS } from '../src/scenery.mjs';
import { feedAt, feedNext, feedWindows, feedPlan, feedKitFor, FEED, FEED_CLIPS, FEED_CLIP, FEED_KITS, FEED_KIT_OF_REGION } from '../src/feed.mjs';

const route = buildRoute(2026);
const w = feedWindows(route);
const at = iso => feedAt(route, Date.parse(iso));
// a crude globe for the tests: the open Pacific and the southern ocean are water
const isLand = (lon, lat) => !(lat < -50 || (lat < 55 && (lon < -125 || lon > 165)));
const plan = feedPlan(route);
const wet = feedPlan(route, isLand);
const stop = name => route.waypoints.find(x => x.name === name);
const MS = FEED.beat * 1000;

test('launch clip lines up with wheels-up and the landing with home', () => {
  assert.equal(new Date(w.launchStart).toISOString(), '2026-12-24T09:05:57.500Z');
  assert.equal(new Date(route.home).toISOString(), '2026-12-25T12:15:00.000Z');
  assert.equal(new Date(w.landingStart).toISOString(), '2026-12-25T12:14:48.000Z');
});

test('before, during and after the flight', () => {
  assert.deepEqual([at('2026-12-24T08:00:00Z').clip, at('2026-12-24T08:00:00Z').still], ['pole_launch', true]);
  const l = at('2026-12-24T09:06:00Z');
  assert.equal(l.clip, 'pole_launch');
  assert.ok(Math.abs(l.offset - 2.5) < 1e-9, 'wheels-up is 2.5 s into the launch clip');
  assert.equal(at('2026-12-25T12:14:57Z').clip, 'pole_landing');
  assert.deepEqual([at('2026-12-25T13:00:00Z').clip, at('2026-12-25T13:00:00Z').still], ['pole_landing', true]);
});

test('the pose graph: every kit can go round a whole delivery from CRUISE back to CRUISE', () => {
  for (const kit of FEED_KITS) {
    const edges = FEED_CLIPS.filter(c => c.kit === kit || c.kit === 'any');
    const seen = new Set(['CRUISE']), queue = ['CRUISE'];
    while (queue.length) { const s = queue.shift(); for (const c of edges) if (c.from === s && !seen.has(c.to)) { seen.add(c.to); queue.push(c.to); } }
    for (const st of ['PARKED_1', 'STANDING_2', 'AT_ENTRY_3', 'INSIDE']) assert.ok(seen.has(st), `${kit}: ${st} unreachable`);
    for (const st of seen) assert.ok(edges.some(c => c.from === st), `${kit}: ${st} is a dead end`);
    assert.equal(edges.filter(c => c.kind.startsWith('in_')).length, 10, `${kit}: ten interiors`);
  }
  assert.equal(new Set(FEED_CLIPS.map(c => c.id)).size, FEED_CLIPS.length, 'clip ids are unique');
});

for (const [name, p] of [['all-land', plan], ['with oceans', wet]]) {
  test(`${name}: the plan covers the whole night, cut on the 0.5 s beat, every clip in the library`, () => {
    assert.equal(p[0].start, w.launchStart);
    assert.equal(p.at(-1).end, w.end);
    for (let i = 1; i < p.length; i++) {
      assert.equal(p[i].start, p[i - 1].end, `gap/overlap at ${i}`);
      assert.equal((p[i].start - w.launchStart) % MS, 0, `cut off the beat at ${i}`);
    }
    for (const s of p) assert.ok(FEED_CLIP[s.clip], s.clip);
  });

  test(`${name}: every cut joins matching poses (the pose graph holds across the whole night)`, () => {
    for (let i = 1; i < p.length; i++) {
      const a = FEED_CLIP[p[i - 1].clip], b = FEED_CLIP[p[i].clip];
      assert.equal(a.to, b.from, `${i}: ${a.id} (→${a.to}) cuts to ${b.id} (${b.from}→)`);
    }
  });

  test(`${name}: real time, 1×: a clip is never stretched or looped, only left early on its cut marks`, () => {
    for (const s of p) {
      const c = FEED_CLIP[s.clip], len = (s.end - s.start) / 1000;
      assert.ok(len <= c.dur + 1e-9, `${s.clip} plays ${len} s of ${c.dur}`);
      if (len < c.dur - 1e-9) {
        assert.ok(c.cuts === 'any' || (c.cuts && Math.abs(len / c.cuts - Math.round(len / c.cuts)) < 1e-9), `${s.clip} left at ${len} s`);
      }
      if (c.cuts !== 'any') assert.ok(len >= FEED.minPiece, `${s.clip}: a ${len} s sliver`);
    }
  });

  test(`${name}: the same clip never plays twice in a row`, () => {
    for (let i = 1; i < p.length; i++) assert.notEqual(p[i].clip, p[i - 1].clip, `${i}: ${p[i].clip}`);
  });

  test(`${name}: a change of world always passes through a cloud`, () => {
    const worldOf = s => (FEED_KITS.includes(s.kit) ? s.kit : s.cat);   // a kit's clips, or sea / night / polar / cloud
    for (let i = 1; i < p.length; i++) {
      const a = worldOf(p[i - 1]), b = worldOf(p[i]);
      if (a !== b && a !== 'cloud' && b !== 'cloud' && p[i - 1].cat !== 'launch' && p[i].cat !== 'landing') assert.fail(`${i}: ${p[i - 1].clip} → ${p[i].clip}`);
    }
  });
}

test('landings touch down within 2 s (plus the beat) of the real arrival of the stop on screen', () => {
  const lands = plan.filter(s => s.cat === 'land');
  assert.ok(lands.length > 500, `${lands.length} landings`);
  for (const s of lands) assert.ok(Math.abs(s.start + FEED.touch * 1000 - s.stop.arrive) <= 2000 + MS, s.stop.name);
});

test('a delivery runs in order: dismount, walk, enter, inside, exit, back, mount, all at one house; then hop or climb', () => {
  let checked = 0;
  for (let i = 0; i < plan.length; i++) {
    if (plan[i].cat !== 'enter') continue;
    let j = i + 1, inside = 0;
    for (; plan[j].cat === 'inside'; j++) inside += plan[j].end - plan[j].start;
    assert.ok(inside >= FEED.insideFloor * 1000, `only ${inside} ms inside at ${plan[i].stop.name}`);
    const ring = [plan[i - 2], plan[i - 1], plan[j], plan[j + 1], plan[j + 2]];
    assert.deepEqual(ring.map(s => s.cat), ['dismount', 'walk', 'exit', 'back', 'mount']);
    for (const s of ring) assert.equal(s.house, plan[i].house, 'one house per cycle');
    assert.ok(['hop', 'climb'].includes(plan[j + 3].cat), `after mount: ${plan[j + 3].cat}`);
    checked++;
  }
  assert.ok(checked > 500, `${checked} cycles`);
});

test('a long stop takes several houses, roof to roof, and takes off at the real departure', () => {
  const kiri = stop('Kiritimati');
  assert.equal(kiri.depart - kiri.arrive, 6 * 60_000);
  const visit = plan.filter(s => s.stop === kiri && !['cruise', 'cloud', 'sea', 'night', 'polar'].includes(s.cat));
  const houses = visit.filter(s => s.cat === 'enter').map(s => s.house);
  assert.ok(houses.length >= 4, `${houses.length} houses`);
  for (let i = 1; i < houses.length; i++) assert.notEqual(houses[i], houses[i - 1], 'the hop goes to the next roof');
  const climb = visit.find(s => s.cat === 'climb');
  assert.ok(Math.abs(climb.start - kiri.depart) <= MS, `climbs ${climb.start - kiri.depart} ms off the departure`);
  assert.equal(visit[0].kit, 'sydney', 'Kiritimati (a Pacific island) uses the Sydney kit');
});

test('a short stop still gets one whole cycle; the feed keeps delivering after the tracker moves on', () => {
  const moscow = stop('Moscow');
  assert.ok(moscow.depart - moscow.arrive < 3000, 'Moscow: a 2.3 s stop');
  const f = at('2026-12-24T20:45:30Z');
  assert.equal(f.stop, moscow, 'still delivering in Moscow 38 s later');
  assert.equal(f.kit, 'krakow');
});

test('regions → kits: every region has a kit, the hero cities get their own, snow goes to Kraków', () => {
  for (const r of KITS) assert.ok(FEED_KITS.includes(FEED_KIT_OF_REGION[r]), r);
  assert.deepEqual(['Kraków', 'Tokyo', 'Oaxaca', 'Sydney'].map(n => feedKitFor(stop(n))), ['krakow', 'tokyo', 'oaxaca', 'sydney']);
  assert.equal(feedKitFor(stop('Chicago')), 'columbus', 'the US kit wins over the snow flag below 49.5°N');
  assert.equal(feedKitFor(stop('Anchorage')), 'krakow', 'sub-arctic: the snowy kit');
  assert.equal(feedKitFor(stop('Moscow')), 'krakow');
  assert.equal(feedKitFor(stop('Columbus')), 'columbus');
  assert.equal(feedKitFor(stop('Los Angeles')), 'columbus', 'the US outside the snow: the Midwest suburb');
  assert.equal(feedKitFor(stop('Auckland')), 'sydney', "'north-american' scenery, but New Zealand stays with Sydney");
  assert.equal(feedKitFor(stop('Mumbai')), 'oaxaca');
  assert.deepEqual(['Lagos', 'Nairobi', 'Johannesburg'].map(n => feedKitFor(stop(n))), ['lagos', 'lagos', 'lagos'], 'sub-Saharan Africa');
  assert.equal(feedKitFor(stop('Khartoum')), 'oaxaca', 'the Sahel keeps the flat-roofed kit');
});

test('the hero cities are delivered on camera', () => {
  for (const n of ['Sydney', 'Tokyo', 'Kraków', 'Oaxaca']) assert.ok(plan.some(x => x.cat === 'land' && x.stop === stop(n)), `${n} not landed`);
});

test('long legs fly high (ocean, dark country, the far north), never minutes over one looping town', () => {
  const first = wet.filter(s => s.end <= stop('Kiritimati').arrive - 8000 && s.cat !== 'launch');
  assert.ok(first.every(s => ['sea', 'polar', 'night', 'cloud'].includes(s.cat)), 'the 54 min leg to Kiritimati');
  assert.ok(first.some(s => s.cat === 'sea'), 'over the Pacific');
  let run = 0;
  for (const s of wet) {
    run = s.cat === 'cruise' ? run + (s.end - s.start) : 0;
    assert.ok(run < FEED.scenicMin * 1000 + 4000, `${s.clip}: ${run} ms over one town`);
  }
});

test('the privacy tag: on behind the blur, off outside', () => {
  const i = plan.findIndex(s => s.cat === 'enter');
  assert.equal(feedAt(route, plan[i].start + 1000).privacy, false, 'walking up to the door');
  assert.equal(feedAt(route, plan[i].start + 3500).privacy, true, 'the blur ramps in');
  assert.equal(feedAt(route, plan[i + 1].start + 5000).privacy, true, 'inside');
  const x = plan.findIndex((s, k) => k > i && s.cat === 'exit');
  assert.equal(feedAt(route, plan[x].start + 500).privacy, true);
  assert.equal(feedAt(route, plan[x].start + 1500).privacy, false, 'back out on the roof');
  assert.equal(feedAt(route, plan[x + 1].start + 1000).privacy, false);
});

test('climbs bank the way the route actually turns', () => {
  const kinds = new Set(plan.filter(s => s.cat === 'climb').map(s => s.clip.slice(-1)));
  assert.deepEqual([...kinds].sort(), ['L', 'R', 'S']);
});

test('feedAt runs forward at 1× inside a shot, and feedNext names the next one', () => {
  const t = Date.parse('2026-12-24T15:12:40Z');
  const a = feedAt(route, t), b = feedAt(route, t + 1500);
  if (a.shot === b.shot) assert.ok(Math.abs(b.offset - a.offset - 1.5) < 1e-9);
  const n = feedNext(route, t);
  assert.equal(n.start, a.until);
  assert.equal(feedAt(route, n.start).clip, n.clip);
});

test('no more than insideMax behind the blur in one house where another roof fits instead', () => {
  let run = 0, worst = 0;
  for (const s of wet) {
    if (s.cat === 'inside') run += s.end - s.start;
    else { worst = Math.max(worst, run); run = 0; }
  }
  // a stop too short for a second house (two cycles + a hop would leave < insideMin each) can run a
  // little over; the 98 s Sydney stop used to sit inside for 64 s
  assert.ok(worst <= 40000, `longest blur ${worst / 1000} s`);
  const syd = stop('Sydney');
  const inSyd = wet.filter(s => s.stop === syd && s.cat === 'enter').length;
  assert.ok(inSyd >= 2, `Sydney takes ${inSyd} houses`);
});

test('open flying: entered on a cut mark, mirrored only between clouds, never in a town', () => {
  for (const s of wet) {
    const c = FEED_CLIP[s.clip];
    if (s.from) {
      assert.ok(['sea', 'night', 'polar'].includes(s.cat), `${s.clip} enters at ${s.from}`);
      assert.equal(s.from % FEED.cruiseCut, 0);
      assert.ok(s.from + (s.end - s.start) / 1000 <= c.dur + 1e-9, `${s.clip} runs past its end`);
    }
    if (s.flip) assert.ok(['sea', 'night', 'polar'].includes(s.cat), `${s.clip} mirrored`);
  }
  for (let i = 1; i < wet.length; i++) {
    const a = wet[i - 1], b = wet[i];
    if (!!a.flip !== !!b.flip) assert.ok(a.cat === 'cloud' || b.cat === 'cloud', `mirror changes at ${new Date(b.start).toISOString()} with no cloud`);
  }
  assert.ok(wet.some(s => s.flip) && wet.some(s => s.from), 'both are used');
  const f = feedAt(route, wet.find(s => s.from).start + 1000, isLand);
  assert.equal(f.offset, wet.find(s => s.from).from + 1);
});
