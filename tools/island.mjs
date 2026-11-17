// The page's land test for Node tools: the same 110m land polygons (data/land-110m.json via decodeTopo)
// and the same even-odd point-in-polygon as ui.js, so feedPlan(route, isLand) in a tool picks sea, night
// and polar legs exactly as the browser does. (feedPlan's default isLand says "land" everywhere.)
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeTopo } from '../src/engine.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const landPolys = decodeTopo(JSON.parse(readFileSync(join(root, 'data', 'land-110m.json'), 'utf8')), 'land');

const pipLonLat = (lon, lat, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

// one function object, so feedPlan's per-route cache hits (it keys on isLand's identity)
export const isLand = (lon, lat) => { let n = 0; for (const poly of landPolys) for (const ring of poly) if (pipLonLat(lon, lat, ring)) n++; return n % 2 === 1; };
