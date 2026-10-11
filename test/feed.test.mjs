import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRoute } from '../src/engine.mjs';
import { feedAt, feedWindows, feedPlan, hopSet, FEED, SCENIC, CLIPS } from '../src/feed.mjs';

const route = buildRoute(2026);
const w = feedWindows(route);
const at = iso => feedAt(route, Date.parse(iso));
const plan = feedPlan(route);
const stop = name => route.waypoints.find(x => x.name === name);

test('launch clip lines up with wheels-up and the landing with home', () => {
  assert.equal(new Date(w.launchStart).toISOString(), '2026-12-24T09:05:57.500Z');
  assert.equal(new Date(route.home).toISOString(), '2026-12-25T12:15:00.000Z');
  assert.equal(new Date(w.landingStart).toISOString(), '2026-12-25T12:14:48.000Z');
});

test('before, during and after the flight', () => {
  assert.deepEqual([at('2026-12-24T08:00:00Z').clip, at('2026-12-24T08:00:00Z').still], ['launch', true]);
  const l = at('2026-12-24T09:06:00Z');
  assert.equal(l.clip, 'launch');
  assert.ok(Math.abs(l.offset - 2.5) < 1e-9, 'wheels-up is 2.5 s into the launch clip');
  assert.equal(at('2026-12-25T12:14:57Z').clip, 'landing');
  assert.deepEqual([at('2026-12-25T13:00:00Z').clip, at('2026-12-25T13:00:00Z').still], ['landing', true]);
});

test('the plan covers the whole night with no gaps or overlaps, cuts on the 0.5 s beat', () => {
  assert.equal(plan[0].start, w.launchStart);
  assert.equal(plan.at(-1).end, w.end);
  for (let i = 1; i < plan.length; i++) {
    assert.equal(plan[i].start, plan[i - 1].end, `gap/overlap at ${i}`);
    assert.equal((plan[i].start - w.launchStart) % (FEED.beat * 1000), 0, 'cut off the beat');
  }
  for (const s of plan) assert.ok(CLIPS.includes(s.clip), s.clip);
});

test('every stop: dive in, rooftops while delivering, climb out (unless the next town is too close)', () => {
  const kiri = stop('Kiritimati');
  const i = plan.findIndex(s => s.cat === 'deliver' && s.stop === kiri);
  const j = plan.findLastIndex(s => s.cat === 'deliver' && s.stop === kiri);
  assert.match(plan[i - 1].clip, /^hop_warm_town_dive_[0P]$/, 'Kiritimati: tropical, small');
  assert.equal(plan[i].clip, 'hop_warm_town_roof_a', 'the rooftops start where the dive ends');
  assert.match(plan[j + 1].clip, /^hop_warm_town_climb_[LSR]$/);
  assert.ok(plan[j].end - kiri.depart <= FEED.loopDur * 1000, 'lingering on the rooftops is less than one pass');
});

test('continuity rules: climb hands over to cruise a; whole passes; the dive matches the last half', () => {
  let checked = 0, afterClimb = false;
  for (let i = 0; i < plan.length; i++) {
    const s = plan[i];
    if (s.cat === 'climb') afterClimb = true;
    else if (s.cat === 'dive' || s.cat === 'deliver' || s.cat === 'landing') afterClimb = false;
    if (s.cat === 'climb' && plan[i + 1].clip.includes('_cruise_')) assert.match(plan[i + 1].clip, /_cruise_a$/);
    if (s.cat === 'dive' && plan[i - 1].clip.includes('_cruise_')) {
      const last = plan[i - 1].clip;
      assert.equal(s.clip.endsWith('dive_P'), last.endsWith('_cruise_a'), `dive ${i} after ${last}`);
      checked++;
    }
    if (afterClimb && s.clip.includes('_cruise_') && plan[i + 1].cat !== 'landing') assert.equal(s.end - s.start, FEED.loopDur * 1000, 'hop cruise passes between a climb and a dive are whole');
    if (s.cat === 'dive' || s.cat === 'climb') assert.equal(s.end - s.start, FEED.hopDur * 1000);
  }
  assert.ok(checked > 100, `checked ${checked} dives`);
});

test('climbs bank the way the route actually turns', () => {
  const kinds = new Set(plan.filter(s => s.cat === 'climb').map(s => s.clip.slice(-1)));
  assert.deepEqual([...kinds].sort(), ['L', 'R', 'S']);
});

test('the same clip never plays twice in a row', () => {
  for (let i = 1; i < plan.length; i++) {
    const a = plan[i - 1], b = plan[i];
    const loops = c => c.startsWith('cruise') || c === 'deliver';
    if (loops(a.cat) && loops(b.cat)) assert.notEqual(a.clip, b.clip, `pass ${i}`);
  }
});

test('no 8 s pass is longer than one loop (a loop never repeats on screen)', () => {
  for (const s of plan) if (s.cat.startsWith('cruise') || s.cat === 'deliver') assert.ok(s.end - s.start <= FEED.loopDur * 1000);
});

test('long ocean legs go scenic; the far north gets the polar set', () => {
  const first = feedAt(route, w.loopsStart + 10 * 60 * 1000, (lon, lat) => false);
  assert.ok(first.cat === 'cruise-polar' || first.cat === 'cruise-ocean');
  assert.ok([...SCENIC.polar, ...SCENIC.ocean, ...SCENIC['ocean-warm']].includes(first.clip));
});

test('snow only where the climate model has snow; cities by population', () => {
  assert.equal(hopSet({ name: 'Moscow', lat: 55.75, lon: 37.6, pop: 12.5 }), 'snow_city');
  assert.equal(hopSet({ name: 'Tromsø', lat: 69.6, lon: 19, pop: 0.08 }), 'snow_town');
  assert.equal(hopSet({ name: 'Tokyo', lat: 35.7, lon: 139.7, pop: 37 }), 'warm_city');
  assert.equal(hopSet({ name: 'Kiritimati', lat: 1.87, lon: -157.4, pop: 0.006 }), 'warm_town');
  assert.equal(hopSet({ name: 'Columbus', lat: 39.96, lon: -83, pop: 2.1 }), 'snow_city', 'a known cold city keeps its snow');
});

test('deterministic: the same instant always shows the same frame', () => {
  const t = Date.parse('2026-12-24T20:44:52Z');
  assert.deepEqual(feedAt(route, t), feedAt(route, t));
});
