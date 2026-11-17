// Hat-cam feed: which rendered clip is on screen at an instant, and how far into it.
// Pure function of (route, time), like everything else here, so the live feed, the dress
// rehearsal and a ?t= deep link all show the same picture. Clips are rendered in Blender
// (the santa-film project) from an action camera strapped to Santa's hat.
//
// A clip library plus a sequencer, never a linear render of the night. Every clip starts and ends
// on one of a few canonical poses (the pose graph below), so cuts between clips are invisible:
//
//   CRUISE ─land_h─▶ PARKED_h ─dismount_h─▶ STANDING_h ─walk_h─▶ AT_ENTRY_h ─enter_h─▶ INSIDE ⟲ in_01…in_10
//   CRUISE ◀─climb_h_L/S/R─ PARKED_h ◀─mount_h─ STANDING_h ◀─back_h─ AT_ENTRY_h ◀─exit_h─ INSIDE
//   PARKED_h ─hop_h─▶ PARKED_h+1            CRUISE ⟲ cruise_a/b/c (a kit's town), sea, night, polar, cloud
//
// h is one of three houses per kit: each roof has its own clips; the interiors are shared, because
// the privacy blur hides which house they belong to.
//
// The route's rhythm (median stop 9 s on the ground, 21 s in the air) is far faster than a real
// delivery (about a minute), and playback is 1×, always: speed is never cheated, only clip choice.
// So the feed lands on a real stop at its real arrival (touchdown within 2 s), delivers to one or
// more houses there, and takes off at the real departure when the stop is long enough. When it is
// not, the cycle keeps going and the caption follows the tracker's real stop. It then cruises to the
// next stop it can reach, preferring big and hero cities. A change of world (one kit's town to
// another's, or out over the ocean) always passes through a cloud, which hides the join.

import { stateAt, hash32, bearing } from './engine.mjs';
import { climateFor, regionFor, strHash } from './scenery.mjs';

export const FEED = {
  launch: { clip: 'pole_launch', dur: 15, lead: 2.5 },   // starts 2.5 s before wheels-up (end of the loading dwell)
  landing: { clip: 'pole_landing', dur: 15, settle: 3 }, // touchdown 3 s before the tracker's "home"
  beat: 0.5,          // every cut lands on a 0.5 s grid (one stride of the walk)
  cruiseCut: 4,       // flying clips hold the seated CRUISE pose on every 4 s mark, so they may be left there
  touch: 6,           // a land clip touches down 6 s in
  minCruise: 4,       // the shortest flight between two roofs
  minPiece: 3,        // no shot shorter than this, except where the blur or a cloud hides the cut
  insideMin: 12,      // at least one interior's worth behind the privacy blur
  insideTarget: 30,   // a long stop is split into houses of about this much inside time each
  insideMax: 20,      // ...and never more than this behind the blur in one house: a long stop takes more roofs
  insideFloor: 10,    // when a stop is split for that, each house still gets one whole interior (the shortest)
  overrun: 20,        // ...and the last one may run this far past the real departure (the caption follows the real stop)
  openChunk: 180,     // a long open leg passes through a cloud about this often; the mirror changes there
  scenicMin: 40,      // a leg at least this long flies high (ocean, dark land, the far north), not over a town
  prefer: 30,         // choosing where to land next, wait up to this long for a bigger city
};

// Clip lengths (s). Exteriors are rendered at full size; interiors at half size and low samples.
const HC_CYCLE = { land: 8, dismount: 5, walk: 8, enter: 4, exit: 4, back: 8, mount: 5, climb: 6, hop: 8, cruise: 8 };
const HC_INTERIORS = [12, 15, 18, 10, 14, 20, 16, 11, 13, 17];
const HC_HOUSES = 3;
const HC_FIXED = HC_CYCLE.dismount + HC_CYCLE.walk + HC_CYCLE.enter + HC_CYCLE.exit + HC_CYCLE.back + HC_CYCLE.mount;
// where the PRIVACY · INTERIOR tag shows inside a clip (s): the blur ramps in over the last second
// of `enter` and out over the first second of `exit`. Where the entry is a doorway he walks through
// (Sydney), the blur follows the lens instead (santa-film clips.threshold_blur): full before the camera
// is in the doorway, clearing only once it is back out; these are its blur > 0.5 spans from clip.json.
const HC_PRIVACY = { enter: [3.0, 4.0], exit: [0, 1.0] };
const HC_PRIVACY_KIT = { sydney: { enter: [2.033, 4.0], exit: [0, 1.2] }, oaxaca: { enter: [2.067, 4.0], exit: [0, 1.067] },
  lagos: { enter: [2.067, 4.0], exit: [0, 1.067] } };   // the same stair-head door choreography

export const FEED_KITS = ['krakow', 'tokyo', 'oaxaca', 'sydney', 'columbus', 'lagos'];

// Regions (scenery.mjs) → hero kits. One table, so a later kit only changes a line here.
// Snow (climateFor) always takes the Kraków kit: it is the only snowy one.
//   columbus  a Midwest suburb (two storeys, siding, shingles, brick chimneys, eave lights): the US and
//           Canada outside the snow. By country, not region: scenery's 'north-american' also holds
//           Australia and New Zealand, which stay with Sydney.
//   krakow  steep tile/slate gables, a roof hatch, light snow: Europe, the Nordics, Russia and its neighbours
//   tokyo   two-storey houses, balconies, dense overhead wires: East Asia, and the dense, wired streets
//           of tropical Asia (Bangkok, Hanoi, Manila)
//   oaxaca  flat azoteas, water tanks, rebar, a stair down to the patio: Latin America, and the flat-roofed,
//           tank-topped cities of the Middle East, South Asia and the Sahel
//   lagos   (phase 4d) a Lagos street behind compound walls: sub-Saharan Africa
//   sydney  hip roofs (terracotta, corrugated metal), verandahs, gum trees: Australia and New Zealand,
//           and the Pacific islands
export const FEED_KIT_OF_REGION = {
  european: 'krakow', nordic: 'krakow', eastern: 'krakow',
  'east-asia': 'tokyo', 'tropical-asia': 'tokyo',
  latin: 'oaxaca', 'middle-east': 'oaxaca', 'south-asia': 'oaxaca', sahel: 'oaxaca',
  'north-american': 'sydney', island: 'sydney', african: 'lagos',
};
export const FEED_KIT_OF_COUNTRY = { USA: 'columbus', Canada: 'columbus' };
const HERO_STOPS = new Set(['Sydney', 'Tokyo', 'Kraków', 'Oaxaca', 'Columbus', 'Lagos']);

export function feedKitFor(stop) {
  // the US kit wins over scenery's snow flag (which takes in Columbus, New York, Chicago...): only the
  // sub-arctic stops (Winnipeg, Calgary, Edmonton, Juneau, Anchorage) go to the snowy Kraków kit
  if (FEED_KIT_OF_COUNTRY[stop.country] && stop.lat < 49.5) return FEED_KIT_OF_COUNTRY[stop.country];
  if (climateFor(stop).snow) return 'krakow';
  return FEED_KIT_OF_REGION[regionFor(stop)] || 'krakow';
}

// ---------- the clip library ----------
// { id, kit, kind, from, to, dur, cuts, house?, touch?, privacy? }
//   cuts: null = always played to the end; a number = may also be left on any multiple of it;
//   'any' = on any beat (behind the blur or inside a cloud nothing can pop)
function hcLibrary() {
  const L = [];
  const add = (kit, kind, from, to, dur, extra = {}) => L.push({ id: `${kit}_${kind}`, kit, kind, from, to, dur, cuts: null, ...extra });
  for (const kit of FEED_KITS) {
    for (let h = 1; h <= HC_HOUSES; h++) {
      const P = `PARKED_${h}`, S = `STANDING_${h}`, E = `AT_ENTRY_${h}`;
      add(kit, `land_${h}`, 'CRUISE', P, HC_CYCLE.land, { house: h, touch: FEED.touch });
      add(kit, `dismount_${h}`, P, S, HC_CYCLE.dismount, { house: h });
      add(kit, `walk_${h}`, S, E, HC_CYCLE.walk, { house: h });
      const pv = HC_PRIVACY_KIT[kit] || HC_PRIVACY;
      add(kit, `enter_${h}`, E, 'INSIDE', HC_CYCLE.enter, { house: h, privacy: pv.enter });
      add(kit, `exit_${h}`, 'INSIDE', E, HC_CYCLE.exit, { house: h, privacy: pv.exit });
      add(kit, `back_${h}`, E, S, HC_CYCLE.back, { house: h });
      add(kit, `mount_${h}`, S, P, HC_CYCLE.mount, { house: h });
      for (const b of 'LSR') add(kit, `climb_${h}_${b}`, P, 'CRUISE', HC_CYCLE.climb, { house: h });
      add(kit, `hop_${h}`, P, `PARKED_${h % HC_HOUSES + 1}`, HC_CYCLE.hop, { house: h });
    }
    for (const c of 'abc') add(kit, `cruise_${c}`, 'CRUISE', 'CRUISE', HC_CYCLE.cruise, { cuts: FEED.cruiseCut });
    HC_INTERIORS.forEach((d, i) => add(kit, `in_${String(i + 1).padStart(2, '0')}`, 'INSIDE', 'INSIDE', d, { cuts: 'any', privacy: [0, d] }));
  }
  // neutral flying shared by every kit: open ocean, high over dark country, the far north, and clouds
  // for the changes of world
  for (const c of 'abc') add('any', `sea_${c}`, 'CRUISE', 'CRUISE', 16, { cuts: FEED.cruiseCut });
  for (const c of 'abc') add('any', `night_${c}`, 'CRUISE', 'CRUISE', 16, { cuts: FEED.cruiseCut });
  for (const c of 'abc') add('any', `polar_${c}`, 'CRUISE', 'CRUISE', 16, { cuts: FEED.cruiseCut });
  for (const c of 'ab') add('any', `cloud_${c}`, 'CRUISE', 'CRUISE', 6, { cuts: 'any' });
  L.push({ id: FEED.launch.clip, kit: 'pole', kind: 'launch', from: 'POLE', to: 'CRUISE', dur: FEED.launch.dur, cuts: null });
  L.push({ id: FEED.landing.clip, kit: 'pole', kind: 'landing', from: 'CRUISE', to: 'POLE', dur: FEED.landing.dur, cuts: null });
  return L;
}
export const FEED_CLIPS = hcLibrary();
export const FEED_CLIP = Object.fromEntries(FEED_CLIPS.map(c => [c.id, c]));
const hcClip = (kit, kind) => FEED_CLIP[`${kit}_${kind}`];
const HC_CAT = { in: 'inside' };

export function feedWindows(route) {
  const launchStart = route.waypoints[0].depart - FEED.launch.lead * 1000;
  const loopsStart = launchStart + FEED.launch.dur * 1000;
  const landingStart = route.home - (FEED.landing.dur - FEED.landing.settle) * 1000;
  return { launchStart, loopsStart, landingStart, end: landingStart + FEED.landing.dur * 1000 };
}

// ---------- the night's shot list, planned once per route ----------
const plans = new WeakMap();

function buildPlan(route, isLand) {
  const W = route.waypoints, win = feedWindows(route), year = route.year;
  const B = FEED.beat * 1000, C = FEED.cruiseCut, TOUCH = FEED.touch * 1000;
  const grid = t => win.launchStart + Math.round((t - win.launchStart) / B) * B;
  const segs = [];
  let last = '';
  const push = (start, c, len, extra = {}) => {      // len in s; a clip is only ever cut short, never stretched
    const end = start + Math.round(len * 1000);
    if (end > start) {
      const k = c.kind.replace(/_.*$/, '');
      segs.push({ start, end, clip: c.id, cat: HC_CAT[k] || k, kit: c.kit, ...extra });
      last = c.id;
    }
    return end;
  };
  // rotate through a pool, never repeating the clip just played
  const turn = {};
  const pick = (key, pool) => {
    const n = pool.length;
    let k = turn[key] ?? hash32(year, strHash(key)) % n;
    if (pool[k % n].id === last) k++;
    turn[key] = k + 1;
    return pool[k % n];
  };
  // lay clips from a pool end to end over `secs`; each may be left early only on its cut marks.
  // phased: enter each clip on one of its cut marks (the seated CRUISE pose holds on every one), so a
  // long leg doesn't cycle the same 16 s pieces in the same order
  const fill = (t, secs, key, pool, extra, phased = false) => {
    let rem = Math.round(secs / FEED.beat) * FEED.beat;
    while (rem >= FEED.beat) {
      const c = pick(key, pool);
      const from = phased && typeof c.cuts === 'number' ? c.cuts * (hash32(year, Math.round(t / 1000)) % Math.round(c.dur / c.cuts)) : 0;
      const avail = c.dur - from;
      let len = Math.min(avail, rem);
      if (len < avail && c.cuts !== 'any') len = Math.floor(len / c.cuts + 1e-9) * c.cuts;
      else if (c.cuts === 'any' && rem > c.dur && rem - c.dur < FEED.minPiece) len = rem - FEED.minPiece;   // no sliver after it
      if (len <= 0) len = rem;                    // (never happens: callers keep flying on its 4 s grid)
      t = push(t, c, len, from ? { ...extra, from } : extra);
      rem -= len;
    }
    return t;
  };
  const pools = {};
  const pool = (kit, kind) => (pools[`${kit}:${kind}`] ??= FEED_CLIPS.filter(c => c.kit === kit && c.kind.startsWith(kind + '_')));

  // which way Santa banks leaving a town: the real change of heading there
  const climbKind = (prev, from, to) => {
    if (!prev || !to || prev.pole || to.pole) return 'S';
    const d = ((bearing(from, to) - bearing(prev, from) + 540) % 360) - 180;   // + = clockwise = right
    return d > 20 ? 'R' : d < -20 ? 'L' : 'S';
  };
  // the next stop to land on: the first one far enough ahead, or a bigger city (a hero city above
  // all) arriving within FEED.prefer seconds of it
  const score = w => (HERO_STOPS.has(w.name) ? 1e6 : 0) + (w.pop || 0);
  const nextTarget = (t, i) => {
    while (i < W.length - 1 && grid(W[i].arrive) - TOUCH < t + FEED.minCruise * 1000) i++;
    if (i >= W.length - 1) return -1;
    let best = i;
    for (let j = i + 1; j < W.length - 1 && W[j].arrive - W[i].arrive <= FEED.prefer * 1000; j++) if (score(W[j]) > score(W[best])) best = j;
    return best;
  };

  // flying [t0, t1), a whole number of 4 s marks. `world` is what is on screen as the leg starts
  // (a kit's town, 'sea', 'polar'); `to` is the stop ahead (null = home). A change of world,
  // including into the land clip at the end, goes through a cloud.
  let world = 'polar';
  const cruise = (t0, t1, to) => {
    const secs = (t1 - t0) / 1000, n = Math.round(secs / C);
    const mid = stateAt(route, (t0 + t1) / 2);
    const dest = to ? feedKitFor(to) : 'polar';
    const runs = [];
    const add = (w, units, flip = 0) => { if (units > 0) runs.push([w, units * C, flip]); };
    if (secs >= FEED.scenicMin) {
      const open = mid.lat >= 58 ? 'polar' : isLand(mid.lon, mid.lat) ? 'night' : 'sea';
      const cin = world !== open ? 1 : 0, cout = open !== dest ? 1 : 0;
      add('cloud', cin);
      // a long leg goes through a cloud about every FEED.openChunk s, and the open-flying footage is
      // mirrored on every other stretch: the switch happens behind the white of the cloud, so nothing
      // (the sack, the bank) can be seen to jump. Into and out of the leg it is never mirrored.
      const chunk = Math.round(FEED.openChunk / C);
      let body = n - cin - cout, flip = 0;
      while (body > 0) {
        const u = body > chunk + 1 ? chunk : body;
        add(open, u, flip);
        body -= u;
        if (body > 1) { add('cloud', 1); body -= 1; flip ^= 1; }
      }
      add('cloud', cout);
    } else if (world !== dest) {
      if (FEED_KITS.includes(world) && n >= 3) {   // half over the town he left, half over the one ahead
        const a = Math.floor((n - 1) / 2);
        add(world, a); add('cloud', 1); add(dest, n - 1 - a);
      } else { add('cloud', 1); add(dest, n - 1); }
    } else add(dest, n);
    let t = t0;
    for (const [w, s, flip] of runs) {
      const kitTown = FEED_KITS.includes(w);
      const p = kitTown ? pool(w, 'cruise') : pool('any', w);
      t = fill(t, s, `cruise:${w}`, p, flip ? { stop: to, flip: true } : { stop: to }, !kitTown && w !== 'cloud');
    }
    world = dest;
    return t;
  };

  // one house: off the sleigh, across the roof, inside (blurred) for `inside` s, back onto the sleigh
  const house = (t, kit, h, inside, stop) => {
    const x = { stop, house: h };
    for (const k of ['dismount', 'walk', 'enter']) t = push(t, hcClip(kit, `${k}_${h}`), HC_CYCLE[k], x);
    t = fill(t, inside, `in:${kit}`, pool(kit, 'in'), x);
    for (const k of ['exit', 'back', 'mount']) t = push(t, hcClip(kit, `${k}_${h}`), HC_CYCLE[k], x);
    return t;
  };
  const lastHouse = {};

  push(win.launchStart, FEED_CLIP[FEED.launch.clip], FEED.launch.dur);
  const end = win.landingStart;
  let t = win.loopsStart, i = 1;
  for (;;) {
    const j = nextTarget(t, i);
    if (j < 0) break;
    const s = W[j];
    const cruiseMs = Math.max(C * 1000, Math.round((grid(s.arrive) - TOUCH - t) / (C * 1000)) * C * 1000);   // touchdown ±2 s
    const visit = HC_CYCLE.land + HC_FIXED + FEED.insideMin + HC_CYCLE.climb + FEED.minCruise;
    if (t + cruiseMs + visit * 1000 > end) break;
    t = cruise(t, t + cruiseMs, s);
    // land on one of the kit's three roofs, not the one used last time in this kit
    const kit = feedKitFor(s);
    let h = 1 + hash32(year, s.i) % HC_HOUSES;
    if (h === lastHouse[kit]) h = h % HC_HOUSES + 1;
    t = push(t, hcClip(kit, `land_${h}`), HC_CYCLE.land, { stop: s, house: h });
    // a long stop takes several houses, roof to roof; a short one still gets one whole cycle
    const R = (Math.max(grid(s.depart), t) - t) / 1000;
    let n = Math.max(1, Math.floor((R + HC_CYCLE.hop) / (HC_FIXED + HC_CYCLE.hop + FEED.insideTarget)));
    // more roofs rather than a minute of blur: add houses while one would sit inside past insideMax,
    // as long as each still gets one whole interior (the shortest is 10 s)
    const insideEach = k => (R - k * HC_FIXED - (k - 1) * HC_CYCLE.hop) / k;
    const fits = k => k * HC_FIXED + (k - 1) * HC_CYCLE.hop + k * FEED.insideFloor <= R + FEED.overrun;
    while (insideEach(n) > FEED.insideMax && fits(n + 1)) n++;
    let left = R - n * HC_FIXED - (n - 1) * HC_CYCLE.hop;
    for (let k = 0; k < n; k++) {
      const share = k === n - 1 ? left : Math.round(left / (n - k) / FEED.beat) * FEED.beat;
      left -= share;
      t = house(t, kit, h, Math.max(n > 1 ? FEED.insideFloor : FEED.insideMin, share), s);
      lastHouse[kit] = h;
      if (k < n - 1) { t = push(t, hcClip(kit, `hop_${h}`), HC_CYCLE.hop, { stop: s, house: h }); h = h % HC_HOUSES + 1; }
    }
    t = push(t, hcClip(kit, `climb_${h}_${climbKind(W[j - 1], s, W[j + 1])}`), HC_CYCLE.climb, { stop: s, house: h });
    world = kit;
    i = j + 1;
  }
  // home: fly on 4 s marks, and end in a cloud (cut anywhere) so the Workshop landing starts on time
  const whole = Math.floor((end - t) / (C * 1000)) * C * 1000;
  if (whole > 0) t = cruise(t, t + whole, null);
  if (end > t) t = fill(t, (end - t) / 1000, 'cruise:cloud', pool('any', 'cloud'), { stop: null });
  push(end, FEED_CLIP[FEED.landing.clip], FEED.landing.dur);
  return segs;
}

export function feedPlan(route, isLand = () => true) {
  const hit = plans.get(route);
  if (hit && hit.isLand === isLand) return hit.segs;
  const segs = buildPlan(route, isLand);
  plans.set(route, { isLand, segs });
  return segs;
}

function feedIndex(segs, t) {
  let lo = 0, hi = segs.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (segs[m].start <= t) lo = m; else hi = m - 1; }
  return lo;
}

// → { clip, offset (s into the clip), still, cat, shot, kit, stop (the stop on screen), house, privacy, until,
//     flip (play it mirrored) }. A segment may enter its clip at `from` s (open flying, on a cut mark).
// Offsets only ever run forward at 1×: nothing loops, nothing is stretched.
export function feedAt(route, time, isLand) {
  const t = +time;
  const w = feedWindows(route);
  if (t < w.launchStart) return { clip: FEED.launch.clip, offset: 0, loop: false, still: true, cat: 'pre', shot: -1, kit: 'pole', privacy: false };
  if (t >= w.end) return { clip: FEED.landing.clip, offset: FEED.landing.dur - 0.05, loop: false, still: true, cat: 'home', shot: -2, kit: 'pole', privacy: false };
  const segs = feedPlan(route, isLand);
  const k = feedIndex(segs, t), s = segs[k];
  const offset = (s.from || 0) + Math.max(0, (t - s.start) / 1000);
  const pv = FEED_CLIP[s.clip].privacy;
  return { clip: s.clip, offset, loop: false, still: false, cat: s.cat, shot: k, kit: s.kit, stop: s.stop, house: s.house,
    privacy: !!pv && offset >= pv[0] && offset < pv[1], until: s.end, flip: !!s.flip };
}

// The shot after the one on screen at `time`, so the player can have it loaded before the cut.
export function feedNext(route, time, isLand) {
  const segs = feedPlan(route, isLand);
  const k = feedIndex(segs, +time) + 1;
  return k < segs.length ? { clip: segs[k].clip, start: segs[k].start, shot: k, from: segs[k].from || 0, flip: !!segs[k].flip } : null;
}
