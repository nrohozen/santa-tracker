// Sleigh-cam feed: which rendered clip is on screen at an instant, and how far into it.
// Pure function of (route, time), like everything else here, so the live feed, the dress
// rehearsal and a ?t= deep link all show the same picture. Clips are rendered in Blender
// (the santa-film project).
//
// The feed follows the route's own rhythm (median stop: 9 s delivering, 21 s flying):
// a 4 s dive into each town, the rooftops loop while delivering, a 4 s climb out, then 8 s cruise
// passes over lit country until the next dive. Every clip in a "hop set" flies the same 7.2 km/s
// over the same world, and clip boundaries meet at the same height, so cuts read as one flight.
// Long legs over ocean or the far north use scenic loops instead. No 8 s pass is ever followed by
// the same clip: at 7.2 km/s nothing within 10 km of the sleigh stays in view longer than ~1.4 s,
// and even the horizon is gone in well under 20 s, so a repeated landscape would be a lie.

import { stateAt, hash32, bearing } from './engine.mjs';
import { climateFor } from './scenery.mjs';

export const FEED = {
  launch: { clip: 'launch', dur: 15, lead: 2.5 },   // starts 2.5 s before wheels-up (end of the loading dwell)
  landing: { clip: 'landing', dur: 15, settle: 3 }, // touchdown 3 s before the tracker's "home"
  loopDur: 8,      // cruise / rooftops / scenic loops
  hopDur: 4,       // dive and climb
  beat: 0.5,       // cuts land on a 0.5 s grid: one reindeer stride, so the gallop never jumps
  scenicMin: 40,   // a leg at least this long over ocean or the far north gets scenic loops
};

export const HOP_SETS = ['snow_town', 'snow_city', 'warm_town', 'warm_city'];
export const SCENIC = {
  ocean: ['cruise_ocean', 'cruise_clouds', 'weather_storm'],
  'ocean-warm': ['cruise_ocean', 'cruise_clouds', 'island_coast'],
  polar: ['cruise_aurora', 'cruise_forest', 'weather_storm', 'cruise_clouds', 'weather_diamond'],
};
const HOP_KINDS = ['cruise_a', 'cruise_b', 'roof_a', 'roof_b', 'dive_0', 'dive_P', 'climb_L', 'climb_S', 'climb_R'];
export const CLIPS = [FEED.launch.clip, FEED.landing.clip,
  ...HOP_SETS.flatMap(s => HOP_KINDS.map(k => `hop_${s}_${k}`)), ...new Set(Object.values(SCENIC).flat())];

// Snowy only where the tracker's climate model has snow on Christmas Eve; cities at 1.5 M people.
export function hopSet(place) {
  return `${climateFor(place).snow ? 'snow' : 'warm'}_${(place.pop || 0) >= 1.5 ? 'city' : 'town'}`;
}

export function feedWindows(route) {
  const launchStart = route.waypoints[0].depart - FEED.launch.lead * 1000;
  const loopsStart = launchStart + FEED.launch.dur * 1000;
  const landingStart = route.home - (FEED.landing.dur - FEED.landing.settle) * 1000;
  return { launchStart, loopsStart, landingStart, end: landingStart + FEED.landing.dur * 1000 };
}

// ---------- the night's shot list, planned once per route ----------
const plans = new WeakMap();

function buildPlan(route, isLand) {
  const W = route.waypoints, win = feedWindows(route);
  const BEAT = FEED.beat * 1000, LOOP = FEED.loopDur * 1000, HOP = FEED.hopDur * 1000;
  const grid = t => win.launchStart + Math.round((t - win.launchStart) / BEAT) * BEAT;
  const segs = [];
  const push = (start, end, clip, cat, extra = {}) => { if (end > start) segs.push({ start, end, clip, cat, ...extra }); };
  let lastPass = '';
  const passes = (start, end, pick, cat, extra) => {   // 8 s passes, never the same clip twice running
    for (let t = start, k = 0; t < end; t += LOOP, k++) {
      let clip = pick(k);
      if (clip === lastPass) clip = pick(k + 1);
      push(t, Math.min(end, t + LOOP), clip, cat, extra);
      lastPass = clip;
    }
  };
  // delivering: the two halves of a 16 s rooftop run, alternating. After a dive the first pass is
  // roof_a (the dive ends one frame before it); a low hop to the next town just keeps alternating.
  const roofs = (t0, t1, place, extra = {}) =>
    passes(t0, t1, k => `hop_${hopSet(place)}_${k % 2 ? 'roof_b' : 'roof_a'}`, 'deliver', { stop: place, ...extra });
  // which way Santa banks leaving a town: the real change of heading there
  const climbKind = (prev, from, to) => {
    if (!prev || !to) return 'climb_S';
    const d = ((bearing(from, to) - bearing(prev, from) + 540) % 360) - 180;   // + = clockwise = right
    return d > 20 ? 'climb_R' : d < -20 ? 'climb_L' : 'climb_S';
  };

  // A leg from `from` (or the Pole) to `to` (or the Pole), starting when the rooftops end.
  // Returns nothing; the caller has already extended the rooftops by `linger`.
  const leg = (t0, t1, prev, from, to) => {
    const climb = from ? HOP : 0, dive = to ? HOP : 0;
    if (t1 - t0 < climb + dive + 1000) { roofs(t0, t1, to || from, { low: true }); return; }   // next town too close to climb
    const m0 = t0 + climb, m1 = t1 - dive;
    const mid = stateAt(route, (m0 + m1) / 2);
    const warm = !climateFor({ ...(to || {}), lat: mid.lat, lon: mid.lon }).snow;
    const overWater = !isLand(mid.lon, mid.lat);
    if (climb) push(t0, m0, `hop_${hopSet(from)}_${climbKind(prev, from, to)}`, 'climb', { stop: from });
    let diveKind = 'dive_0';
    if ((m1 - m0) / 1000 >= FEED.scenicMin && (mid.lat >= 58 || overWater)) {
      const pool = mid.lat >= 58 ? SCENIC.polar : warm ? SCENIC['ocean-warm'] : SCENIC.ocean;
      const seed = hash32(route.year, Math.round(m0 / 1000));
      passes(m0, m1, k => pool[(seed + k) % pool.length], mid.lat >= 58 ? 'cruise-polar' : 'cruise-ocean', { stop: to });
    } else {
      // the 16 s cruise world in order: a, b, a, b… (a climb always hands over to a); whole passes
      // only, so the dive starts exactly where the last half ended
      const set = hopSet({ ...(to || from || {}), lat: mid.lat, lon: mid.lon, pop: (to || from || {}).pop });
      const n = Math.ceil((m1 - m0) / LOOP - 1e-9);   // whole passes between a climb and a dive; legs to/from the Pole may end on a partial one
      for (let k = 0; k < n; k++) push(m0 + k * LOOP, Math.min(m1, m0 + (k + 1) * LOOP), `hop_${set}_cruise_${'ab'[k % 2]}`,
        overWater ? 'cruise-ocean' : 'cruise-land', { stop: to });
      lastPass = '';
      if (n % 2) diveKind = 'dive_P';
    }
    if (dive) push(m1, t1, `hop_${hopSet(to)}_${diveKind}`, 'dive', { stop: to });
  };
  // seconds left over after whole cruise passes: Santa lingers that long on the rooftops before climbing
  const linger = (t0, t1, from, to) => {
    if (!from || !to) return 0;
    const M = t1 - t0 - 2 * HOP;
    return M < 1000 ? 0 : M % LOOP;
  };

  push(win.launchStart, win.loopsStart, FEED.launch.clip, 'launch');
  let t = win.loopsStart, prev = null, prevprev = null;
  for (let i = 1; i < W.length - 1; i++) {
    const w = W[i], arrive = grid(w.arrive), depart = grid(w.depart);
    leg(t, arrive, prevprev, prev, w);
    const next = i + 1 < W.length - 1 ? W[i + 1] : null;
    const nextArrive = next ? grid(next.arrive) : win.landingStart;
    const r = linger(depart, nextArrive, w, next);
    roofs(arrive, depart + r, w);
    t = depart + r; prevprev = prev; prev = w;
  }
  leg(t, win.landingStart, prevprev, prev, null);
  push(win.landingStart, win.end, FEED.landing.clip, 'landing');
  return segs;
}

export function feedPlan(route, isLand = () => true) {
  const hit = plans.get(route);
  if (hit && hit.isLand === isLand) return hit.segs;
  const segs = buildPlan(route, isLand);
  plans.set(route, { isLand, segs });
  return segs;
}

// → { clip, offset (s into the clip), loop, still, cat, shot, stop }
export function feedAt(route, time, isLand) {
  const t = +time;
  const w = feedWindows(route);
  if (t < w.launchStart) return { clip: FEED.launch.clip, offset: 0, loop: false, still: true, cat: 'pre', shot: -1 };
  if (t >= w.end) return { clip: FEED.landing.clip, offset: FEED.landing.dur - 0.05, loop: false, still: true, cat: 'home', shot: -2 };
  const segs = feedPlan(route, isLand);
  let lo = 0, hi = segs.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (segs[m].start <= t) lo = m; else hi = m - 1; }
  const s = segs[lo];
  const into = Math.max(0, (t - s.start) / 1000);
  const once = s.cat === 'launch' || s.cat === 'landing' || s.cat === 'dive' || s.cat === 'climb';
  return { clip: s.clip, offset: once ? into : into % FEED.loopDur, loop: !once, still: false, cat: s.cat, shot: lo, stop: s.stop, low: !!s.low };
}
