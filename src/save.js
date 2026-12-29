// Turns a running game into text and back. The whole state is stored, not the list of actions, so a save still
// opens after prices or rules change. Objects are written once each and referred to by number, since they point at each other.
import { TRACKS, CFG, SERVICES } from './config.js';
import { makeRng } from './rng.js';
import { Sim } from './sim.js';
import { Network, segKey, stationSize, trackFor } from './network.js';
import { Demand } from './demand.js';
import { Projects, PROJECTS } from './projects.js';

export const SAVE_FORMAT = 1;
const CLASSES = { Sim, Network, Demand, Projects };
const SKIP = new Set(['cache', 'events', 'fleets', 'fleetAt', 'plans', 'routes', 'walls', 'lots', 'yard']);      // worked out again when needed

export function packSim(sim) {
  const seen = new Map(), todo = [], out = [];
  const ref = o => { let i = seen.get(o); if (i === undefined) { i = seen.size; seen.set(o, i); todo.push(o); } return [i]; };
  const val = v => typeof v === 'number' ? Number.isFinite(v) ? v : [String(v)] : v === undefined ? ['undefined'] : v === null || typeof v !== 'object' && typeof v !== 'function' ? v : ref(v);
  ref(sim);
  for (let k = 0; k < todo.length; k++) {
    const o = todo[k];
    if (o === sim.map) out.push(['map']); else if (o === sim.terrain) out.push(['terrain']);
    else if (typeof o === 'function') out.push(['dice', o.state()]);
    else if (Array.isArray(o)) out.push(['list', o.map(val)]);
    else if (o instanceof Map) out.push(['map of', [...o].map(([a, b]) => [val(a), val(b)])]);
    else if (o instanceof Set) out.push(['set', [...o].map(val)]);
    else {
      const kind = Object.keys(CLASSES).find(c => Object.getPrototypeOf(o) === CLASSES[c].prototype); if (!kind && Object.getPrototypeOf(o) !== Object.prototype) throw new Error('Cannot save ' + o.constructor?.name);
      const props = {}; for (const [key, d] of Object.entries(Object.getOwnPropertyDescriptors(o))) if ('value' in d && !SKIP.has(key) && (typeof d.value !== 'function' || d.value.state)) props[key] = val(d.value);
      out.push([kind || 'thing', props]);
    }
  }
  return { format: SAVE_FORMAT, nodes: out };
}

export function unpackSim(data, map) {
  if (data?.format !== SAVE_FORMAT) throw new Error('This save was made by a different version of the game');
  const fresh = new Sim(map, 1), nodes = data.nodes;       // supplies the terrain
  const made = nodes.map(([kind, v]) => kind === 'map' ? map : kind === 'terrain' ? fresh.terrain : kind === 'dice' ? makeRng(v) : kind === 'list' ? [] : kind === 'map of' ? new Map() : kind === 'set' ? new Set() : CLASSES[kind] ? Object.create(CLASSES[kind].prototype) : {});
  const val = v => !Array.isArray(v) ? v : typeof v[0] === 'number' ? made[v[0]] : v[0] === 'undefined' ? undefined : Number(v[0]);
  nodes.forEach(([kind, v], i) => {
    const o = made[i];
    if (kind === 'list') for (const x of v) o.push(val(x)); else if (kind === 'map of') for (const [a, b] of v) o.set(val(a), val(b)); else if (kind === 'set') for (const x of v) o.add(val(x));
    else if (kind === 'thing' || CLASSES[kind]) for (const k of Object.keys(v)) o[k] = val(v[k]);
  });
  const sim = made[0]; if (!(sim instanceof Sim)) throw new Error('This save is damaged');
  sim.cache = new Map(); sim.events = []; for (const s of sim.net.stations.values()) stationSize(s);
  for (const p of sim.projects.list) p.about = PROJECTS[p.type].about;
  for (const g of sim.net.segments.values()) if (g.level > 2) { g.level = 2; g.pairs = 2; }      // a second pair used to be the third step
  if ([...sim.net.lines.values()].some(l => !l.kind)) toTracks(sim);
  if (toExtras(sim.net)) sim.refresh(); sim.twists ||= []; sim.boons ||= [];      // saves from before twists and deals
  if ([...sim.net.stations.values()].some(s => !s.cars)) {      // saves from before platforms had a length: long enough for the trains that stop there
    const L = CFG.station.length; for (const s of sim.net.stations.values()) s.cars = L.cars;
    for (const R of sim.net.lines.values()) if (R.id === R.root) { const most = Math.max(0, ...sim.net.fleet(R).trains.map(t => t.cars)); for (const o of sim.net.family(R)) for (const i of sim.net.called(o)) { const s = sim.net.stations.get(i); s.cars = Math.max(s.cars, most); } }
  }
  sim.wire(); sim.net.buildRoutes(); if (newGround(sim)) { sim.seen = null; sim.refresh(); }
  for (const t of sim.tiles) for (const k of ['stranded', 'inbound']) {      // saves from before people walked between places that share a station
    const go = t[k].filter(p => sim.localWalk(p.at, p.work) !== null); if (go.length) { t[k] = t[k].filter(p => !go.includes(p)); for (const p of go) sim.depart(p, p.work, true); }
  }
  return sim;
}
// A map can be corrected after a game was saved on it. Neighbourhoods that now lie in water move to the nearest dry land. True if
// that, or a different river, changes who can walk to which station.
function newGround(sim) {
  const T = sim.terrain; let moved = false;
  for (const t of sim.tiles) {
    if (T.at(t.x, t.y) !== 1) continue; let best = null;
    for (let i = -20; i <= 20; i++) for (let j = -20; j <= 20; j++) { const x = t.x + i * 0.1, y = t.y + j * 0.1, d = i * i + j * j; if (d <= 400 && (!best || d < best.d) && T.inside(x, y) && [[0, 0], [0.16, 0], [-0.16, 0], [0, 0.16], [0, -0.16]].every(([a, b]) => T.at(x + a, y + b) === 0)) best = { x, y, d }; }
    if (best) { t.x = best.x; t.y = best.y; moved = true; }
  }
  return moved || sim.tiles.some(t => [...sim.net.stations.values()].some(s => Math.hypot(s.x - t.x, s.y - t.y) <= CFG.station.walk && sim.walkBlocked(s, t) === t.access.some(a => a.s === s.id)));
}
// Saves from before extra services: a short run was one more main service that ended at a middle stop. How often each runs stays the same.
function toExtras(net) {
  let any = false;
  for (const R of [...net.lines.values()].filter(l => l.id === l.root && !l.loop)) {
    const kin = net.base(R), into = new Set(kin.flatMap(o => o.stops.slice(1))), out = new Set(kin.flatMap(o => o.stops.slice(0, -1))), part = o => into.has(o.stops[0]) || out.has(o.stops.at(-1)), short = kin.filter(part); if (!short.length) continue; any = true;
    if (part(R)) { const o = kin.find(o => !part(o)); for (const k of ['stops', 'trains', 'load', 'rode', 'rodeLog']) [R[k], o[k]] = [o[k], R[k]]; short[short.indexOf(R)] = o; }      // the first service has to be a full one
    const w = o => (R.weights?.[o.stops[0]] || 1) * (R.weights?.[o.stops.at(-1)] || 1), fit = v => Math.max(1, Math.min(9, v)); R.main = fit(kin.filter(o => !short.includes(o)).reduce((m, o) => m + w(o), 0));
    for (const o of short) Object.assign(o, { own: true, type: 'short', label: SERVICES.short.name, weight: fit(w(o)), skips: Object.fromEntries(o.stops.filter(i => R.skips?.[i]).map(i => [i, true])) });
    for (const g of net.segments.values()) for (const o of kin) g.lines.delete(o.id); for (const o of kin) for (const k of net.lineSegments(o)) net.segments.get(k).lines.add(o.id);
    for (const k in R.weights) if (!net.isEnd(R, +k)) delete R.weights[k]; R.sent = {}; net.version++;
  }
  return any;
}
// Saves from before track existed on its own: each line's track becomes the kind most of its trains need. Trains that don't
// fit go to the depot, and shared track gets enough capacity for the trains already on it.
function toTracks(sim) {
  const net = sim.net, roots = [...net.lines.values()].filter(l => l.id === l.root), old = net.segments; net.segments = new Map();
  for (const R of roots) {
    const kin = net.family(R), count = { metro: 0.5 }; for (const o of kin) for (const t of o.trains) count[trackFor(t.type)] = (count[trackFor(t.type)] || 0) + 1; const kind = Object.keys(count).sort((a, b) => count[b] - count[a])[0];
    for (const o of kin) { o.kind = kind; for (const key of net.lineSegments(o)) { const g = old.get(key.split(':')[0]); if (!net.segments.has(key)) net.segments.set(key, { a: g.a, b: g.b, kind, level: 0, path: g.path, price: g.price, lines: new Set() }); const n = net.segments.get(key); n.lines.add(o.id); n.level = Math.max(n.level, Math.min(2, R.signals || 0)); } }
    delete R.signals; net.version++; for (const t of kin.flatMap(o => o.trains)) if (!TRACKS[kind].trains.includes(t.type)) sim.toDepot(R, t);
  }
  net.version++; for (const g of net.segments.values()) { while (g.level < 2 && net.trackUse(g) > net.trackLimit(g) + 1e-9) g.level++; if (net.trackUse(g) > net.trackLimit(g) + 1e-9) g.pairs = 2; }
  net.version++; sim.refresh();
}
// What the list of saves shows
export const summary = sim => ({ city: sim.map.id, map: sim.map.edition || 1, day: +(sim.time / CFG.day).toFixed(2), tick: sim.tick, seed: sim.seed, delivered: sim.delivered, residents: sim.residents.length, money: Math.floor(sim.money), lines: sim.net.families, stations: sim.net.stations.size });
