// Stations, track segments, lines and trains: building, pricing, refunds and passenger routing.
import { CFG, LINE_COLORS, SERVICES, STATIONS, TRACKS, TRAINS } from './config.js';
import { bends, cutPath, detours, nearestOnPath, pathLength } from './terrain.js';

// Two stations can be joined by one track of each kind, so the kind is part of the key (left out for metro).
export const segKey = (a, b, kind = 'metro') => (a < b ? a + '-' + b : b + '-' + a) + (kind === 'metro' ? '' : ':' + kind);
export const slotsOf = type => TRAINS[type].slots || 1;
export const trackFor = type => Object.keys(TRACKS).find(k => TRACKS[k].trains.includes(type));

// Extras beyond the basic station, worked out from its floors
export const stationSize = s => Object.defineProperties(s, { floors: { configurable: true, enumerable: true, get() { return this.decks.length - 1; } }, platforms: { configurable: true, enumerable: true, get() { return this.decks.reduce((m, p) => m + p - 1, 0); } } });

export class Network {
  constructor(terrain) {
    this.t = terrain; this.stations = new Map(); this.segments = new Map(); this.lines = new Map();
    this.nextStation = 1; this.nextLine = 1; this.nextTrain = 1; this.version = 0;
    this.region = null;          // buildable rectangle {x0, y0, x1, y1}, set by the simulation
  }

  // ---- branches ----
  // A line can fan out at both ends, like the RER A: a shared trunk with up to three end stations on each side.
  // Track is oriented from the "first" side to the "last" side, and one service runs between every pair of ends that
  // can be linked without turning back. Services share number, colour, platforms and ONE fleet: at each end station
  // a train picks its next destination. `root` is the id of the original service, which always exists.
  // These are the main services and always cover the whole line. The player can add extra ones (`own`): short runs, rapids
  // and so on, each with its own name, share of trains (`weight`) and passed stops (`skips`), along a part of a main path.
  family(l) { return [...this.lines.values()].filter(o => o.root === l.root); }
  base(l) { return this.family(l).filter(o => !o.own); }
  extras(l) { return this.family(l).filter(o => o.own); }
  roots(ids) { return new Set([...ids].map(i => this.lines.get(i)?.root ?? i)); }
  get families() { return this.roots(this.lines.keys()).size; }
  // Oriented track pieces and the stations they enter and leave.
  tree(l) {
    const edges = new Map(); for (const o of this.base(l)) for (let i = 1; i < o.stops.length; i++) edges.set(segKey(o.stops[i - 1], o.stops[i]), [o.stops[i - 1], o.stops[i]]);
    const list = [...edges.values()], into = new Set(list.map(e => e[1])), out = new Set(list.map(e => e[0]));
    return { edges: list, into, out, nodes: new Set(list.flat()) };
  }
  // Rebuilds the main services from oriented track. Trains of services that vanish go to the root.
  retile(root, edges) {
    const out = new Map(), into = new Set(edges.map(e => e[1])), paths = []; for (const [a, b] of edges) out.set(a, [...(out.get(a) || []), b]);
    const walk = path => { const v = path[path.length - 1], next = out.get(v) || []; if (path.length > 1 && !next.length) paths.push(path); for (const n of next) walk([...path, n]); };
    for (const v of new Set(edges.map(e => e[0]))) if (!into.has(v)) walk([v]);
    const kin = this.base(root), free = new Set(kin), take = paths.map(p => { const o = [...free].find(o => o.stops[0] === p[0] && o.stops[o.stops.length - 1] === p[p.length - 1]); if (o) free.delete(o); return o; });
    if (free.has(root)) { let i = take.findIndex(o => !o); if (i < 0) { i = 0; free.add(take[0]); } take[i] = root; free.delete(root); }
    paths.forEach((p, i) => {
      let o = take[i]; if (!o && free.size) { o = [...free][0]; free.delete(o); }
      if (!o) { o = { id: this.nextLine++, root: root.id, num: root.num, kind: root.kind, name: root.name, color: root.color, trains: [], load: 0, rode: 0, rodeLog: [], loop: false }; this.lines.set(o.id, o); }
      o.stops = p;
    });
    for (const o of free) { root.trains.push(...o.trains); root.rode += o.rode; this.lines.delete(o.id); }
    const ids = new Set([...kin, ...this.family(root)].map(o => o.id)); for (const g of this.segments.values()) for (const id of ids) g.lines.delete(id);
    for (const o of this.family(root)) for (const k of this.lineSegments(o)) this.segments.get(k).lines.add(o.id);
    root.sent = {}; this.version++; this.refit(root);
  }

  // ---- extra services ----
  // Lays an extra service along the main path that holds most of the stations in `want` (and `must`, if given), from the
  // first of them to the last. Stations in between that aren't wanted are passed. False if fewer than two are left.
  place(o, want, must = null) {
    const R = this.lines.get(o.root), w = new Set(must == null ? want : [...want, must]); if (R.loop) return this.placeRing(o, R, w); const hits = p => p.filter(i => w.has(i)).length, paths = this.base(R).map(b => b.stops).filter(p => must == null || p.includes(must)); if (!paths.length) return false;
    const path = paths.reduce((a, b) => hits(b) > hits(a) ? b : a), at = path.map((v, i) => w.has(v) ? i : -1).filter(i => i >= 0); if (at.length < 2) return false;
    for (const g of this.segments.values()) g.lines.delete(o.id);
    o.loop = false; o.stops = path.slice(at[0], at.at(-1) + 1); o.skips = Object.fromEntries(o.stops.filter(i => !w.has(i)).map(i => [i, true])); for (const k of this.lineSegments(o)) this.segments.get(k).lines.add(o.id);
    R.sent = {}; this.version++; return true;
  }
  // On a closed loop short runs go back and forth along a part of the ring, and all other services run all the way round.
  // Those can only take turns where the ring starts, so they all stop there.
  placeRing(o, R, w) {
    const ring = R.stops, n = ring.length, part = o.type === 'short'; if (!part) w.add(ring[0]); const at = ring.map((v, i) => w.has(v) ? i : -1).filter(i => i >= 0); if (at.length < 2) return false; let stops = [...ring];
    if (part) {      // of all stretches that hold the wanted stops: the one most like the service's present route, or the shortest
      const link = (a, b) => segKey(a, b), had = new Set(o.stops.slice(1).map((b, i) => link(o.stops[i], b))); let best = null;
      at.forEach((from, k) => { const to = at[(k + at.length - 1) % at.length], p = Array.from({ length: (to - from + n) % n + 1 }, (_, i) => ring[(from + i) % n]), same = p.slice(1).filter((b, i) => had.has(link(p[i], b))).length, cost = had.size ? had.size + p.length - 1 - 2 * same : 0; if (!best || cost < best.cost || cost === best.cost && p.length < best.p.length) best = { p, cost }; }); stops = best.p;
    }
    for (const g of this.segments.values()) g.lines.delete(o.id); o.loop = !part; o.stops = stops; o.skips = Object.fromEntries(stops.filter(i => !w.has(i)).map(i => [i, true])); for (const k of this.lineSegments(o)) this.segments.get(k).lines.add(o.id);
    R.sent = {}; this.version++; return true;
  }
  addExtra(l, type, stops, weight = 1) {
    const R = this.lines.get(l.root), start = R.loop && type !== 'short' && !this.extras(R).some(o => o.loop) ? R.stops.findIndex(i => stops.includes(i)) : 0; if (start > 0) R.stops = [...R.stops.slice(start), ...R.stops.slice(0, start)];      // the ring may as well start at a station the new service serves
    const o = { id: this.nextLine, root: R.id, own: true, type, label: SERVICES[type].name, weight, skips: {}, num: R.num, kind: R.kind, name: R.name, color: R.color, stops: [], trains: [], load: 0, rode: 0, rodeLog: [], loop: false };
    if (!this.place(o, stops)) return null; this.lines.set(o.id, o); this.nextLine++; this.version++; return o;
  }
  dropExtra(o) { const R = this.lines.get(o.root); R.trains.push(...o.trains); R.rode += o.rode; for (const g of this.segments.values()) g.lines.delete(o.id); this.lines.delete(o.id); R.sent = {}; this.version++; }
  called(o) { return o.stops.filter(i => this.calls(o, i)); }
  // After the line changed shape: extra services keep the stops that are still on it. Those that stop everywhere also take in new ones.
  refit(R) { for (const o of this.extras(R)) { const all = !Object.keys(o.skips).length, want = this.called(o); if (!this.place(o, want)) this.dropExtra(o); else if (all) o.skips = {}; } }

  // End stations of a line: { id, side: 0 first or 1 last, weight, every: seconds between trains there }.
  ends(l) {
    const R = this.lines.get(l.root); if (R.loop) return []; const F = this.fleet(R), found = new Map(), main = new Set(this.base(R));
    for (const o of [...main, ...this.extras(R)]) for (const [side, id] of [[0, o.stops[0]], [1, o.stops[o.stops.length - 1]]]) { const k = side + ':' + id, e = found.get(k) || (main.has(o) ? { id, side, weight: R.weights?.[id] || 1, rate: 0 } : null); if (e) { e.rate += F.rate.get(o.id); found.set(k, e); } }
    return [...found.values()].map(e => ({ ...e, every: 1 / e.rate })).sort((a, b) => a.side - b.side);
  }
  // Shared facts about a line's fleet, remembered until something changes. Departures are split between the main service (`main`,
  // divided over branches by the weights of their ends) and the extra ones (`weight`). Trains switch between services that share an
  // end station; services that share none form separate `groups`, each with whole trains of its own. `rate`: trains per second, one way.
  fleet(l) {
    if (this.fleetAt !== this.version) { this.fleetAt = this.version; this.fleets = new Map(); }
    let F = this.fleets.get(l.root); if (!F) this.fleets.set(l.root, F = this.planFleet(l)); return F;
  }
  planFleet(l, more = []) {      // more: trains to try out
    const R = this.lines.get(l.root), kin = this.family(l), trains = [...kin.flatMap(o => o.trains), ...more], P = this.pools(R, kin, trains); if (P) return this.planPools(R, kin, trains, P); let F; const run = trains.filter(t => t.delay <= 0); let speed = Infinity; for (const t of run) speed = Math.min(speed, TRAINS[t.type].speed); if (speed === Infinity) speed = TRAINS[trains[0]?.type || TRACKS[R.kind].trains[0]].speed;
    const own = kin.map(o => o.own ? 0 : o.loop ? 1 : (R.weights?.[o.stops[0]] || 1) * (R.weights?.[o.stops[o.stops.length - 1]] || 1)), all = own.reduce((m, v) => m + v, 0), w = kin.map((o, i) => o.own ? o.weight : own[i] / all * (R.main || 1)), sum = w.reduce((m, v) => m + v, 0), share = new Map(kin.map((o, i) => [o.id, w[i] / sum]));
    const trip = new Map(kin.map(o => [o.id, this.tripTime(o, speed)])), cycle = kin.reduce((m, o) => m + share.get(o.id) * trip.get(o.id), 0), on = new Map(); for (const o of kin) for (const k of this.lineSegments(o)) on.set(k, (on.get(k) || 0) + share.get(o.id));
    const groups = [], last = o => o.stops[o.stops.length - 1]; for (const o of [R, ...kin.filter(o => o !== R)]) { const near = groups.filter(g => g.kin.some(p => !p.loop === !o.loop && (p.stops[0] === o.stops[0] || last(p) === last(o)))), g = near[0] || { kin: [] }; if (!near.length) groups.push(g); g.kin.push(o, ...near.slice(1).flatMap(x => x.kin)); for (const x of near.slice(1)) groups.splice(groups.indexOf(x), 1); }
    for (const g of groups) { g.share = g.kin.reduce((m, o) => m + share.get(o.id), 0); g.work = g.kin.reduce((m, o) => m + share.get(o.id) * trip.get(o.id), 0); g.part = g.work / cycle; } this.allot(groups, trains.length).forEach((n, i) => { groups[i].n = n; });
    const rate = new Map(); for (const g of groups) for (const o of g.kin) rate.set(o.id, trains.length ? g.n * run.length / trains.length * share.get(o.id) / g.work : 0);
    const flow = new Map(); for (const o of kin) for (const k of this.lineSegments(o)) flow.set(k, (flow.get(k) || 0) + rate.get(o.id));
    F = { kin, groups, rate, top: Math.max(0, ...flow.values()), trains, used: trains.reduce((m, t) => m + slotsOf(t.type), 0), running: run.length, speed, share, cycle, on }; return F;
  }
  // Services can ask for one kind of train (`train`). Each kind that is asked for and there forms a pool with the services that ask
  // for it; the rest share the other trains. Nothing is left standing: a service whose kind is missing takes other trains, and
  // the other way round. Returns null when everything shares, or { of: service id -> pool, home: train type -> pool }.
  pools(R, kin, trains) {
    if (!kin.some(o => o.train)) return null; const have = new Map(); for (const t of trains) have.set(t.type, (have.get(t.type) || 0) + 1);
    const ask = o => o.own ? o.train : R.train, of = new Map(kin.map(o => [o.id, have.has(ask(o)) ? ask(o) : ''])), keys = new Set(of.values()), other = [...have.keys()].filter(k => !keys.has(k));
    if (keys.has('') && !other.length) { const most = [...keys].filter(k => k).sort((a, b) => have.get(b) - have.get(a))[0]; for (const [id, k] of of) if (!k) of.set(id, most || ''); keys.delete(''); }
    if (keys.size < 2) return null; const rest = keys.has('') ? '' : of.get(R.id); return { of, home: type => keys.has(type) ? type : rest };
  }
  // As in fleet(), but every pool has its own trains, speed and spacing. How often a service runs follows from the trains of its pool.
  planPools(R, kin, trains, P) {
    const F = { kin, trains, groups: [], rate: new Map(), share: new Map(), on: new Map(), pools: new Map(), of: P.of, home: P.home, used: trains.reduce((m, t) => m + slotsOf(t.type), 0) }, planned = new Map();
    for (const key of new Set(P.of.values())) {
      const mine = kin.filter(o => P.of.get(o.id) === key), cars = trains.filter(t => P.home(t.type) === key), run = cars.filter(t => t.delay <= 0), speed = Math.min(...(run.length ? run : cars).map(t => TRAINS[t.type].speed)), main = mine.filter(o => !o.own);
      const part = o => o.loop ? 1 : (R.weights?.[o.stops[0]] || 1) * (R.weights?.[o.stops.at(-1)] || 1), all = main.reduce((m, o) => m + part(o), 0), w = new Map(mine.map(o => [o.id, o.own ? o.weight : part(o) / all * (R.main || 1)])), sum = [...w.values()].reduce((m, v) => m + v, 0);
      const work = o => w.get(o.id) / sum * this.tripTime(o, speed), cycle = mine.reduce((m, o) => m + work(o), 0), groups = [];
      for (const o of mine) { const near = groups.filter(g => g.kin.some(p => !p.loop === !o.loop && (p.stops[0] === o.stops[0] || p.stops.at(-1) === o.stops.at(-1)))), g = near[0] || { kin: [], pool: key }; if (!near.length) groups.push(g); g.kin.push(o, ...near.slice(1).flatMap(x => x.kin)); for (const x of near.slice(1)) groups.splice(groups.indexOf(x), 1); }
      for (const g of groups) { g.work = g.kin.reduce((m, o) => m + work(o), 0); g.part = g.work / cycle; } this.allot(groups, cars.length).forEach((n, i) => { groups[i].n = n; });
      for (const g of groups) for (const o of g.kin) { const r = g.n * w.get(o.id) / sum / g.work; planned.set(o.id, r); F.rate.set(o.id, r * run.length / cars.length); }
      F.groups.push(...groups); F.pools.set(key, { key, kin: mine, trains: cars, running: run.length, speed, cycle, weight: w });
    }
    const sum = [...planned.values()].reduce((m, v) => m + v, 0); for (const [id, r] of planned) F.share.set(id, r / sum);
    F.cycle = trains.length / sum; F.running = trains.filter(t => t.delay <= 0).length; F.speed = Math.min(...[...F.pools.values()].map(p => p.speed));
    const flow = new Map(); for (const o of kin) for (const k of this.lineSegments(o)) { F.on.set(k, (F.on.get(k) || 0) + F.share.get(o.id)); flow.set(k, (flow.get(k) || 0) + F.rate.get(o.id)); } F.top = Math.max(0, ...flow.values()); return F;
  }
  // The services and trains that take turns with this one: all of the line's, or those of its pool.
  pool(line) { const F = this.fleet(line); return F.pools?.get(F.of.get(line.id)) || { key: '', ...F }; }
  // Whole trains for each group: its part of n, leftovers to the largest remainders. The main service always gets the first one.
  allot(groups, n) {
    const want = groups.map(g => g.part * n), out = want.map(v => Math.floor(v + 1e-9)); if (n && !out[0]) out[0] = 1;
    const sum = () => out.reduce((m, v) => m + v, 0); while (sum() < n) { let k = 0; for (let i = 1; i < out.length; i++) if (want[i] - out[i] > want[k] - out[k] + 1e-9) k = i; out[k]++; }
    while (sum() > n) { let k = -1; for (let i = 1; i < out.length; i++) if (out[i] && (k < 0 || out[i] - want[i] > out[k] - want[k])) k = i; out[k]--; } return out;
  }

  // ---- prices ----
  cut(k) { return this.cuts?.[k] ?? 1; }      // price factors from deals and twists, see deals.js
  trackCost(price, kind) { return (price.total - (price.riverCost + price.hillCost) * (1 - this.cut('cross'))) * TRACKS[kind].rate; }
  stationCost(x, y, kind = 'small') { return this.cut('station') * (this.t.at(x, y) === 2 ? CFG.cost.stationHill : this.t.inOld(x, y) ? CFG.cost.stationOld : CFG.cost.station) + this.gradeCost({ floors: 0, platforms: 0 }, kind); }
  stationProblem(x, y) {
    if (!this.t.inside(x, y)) return 'Outside the map';
    const r = this.region; if (r && (x < r.x0 || x > r.x1 || y < r.y0 || y > r.y1)) return 'The city has not reached here yet';
    if (this.t.at(x, y) === 1) return "Can't build in the river";
    for (const s of this.stations.values()) if (Math.hypot(s.x - x, s.y - y) < CFG.station.minGap) return 'Too close to another station';
    return null;
  }
  lineFee(n = this.families) { const C = CFG.cost; return this.cut('line') * (C.line + C.lineStep * n + C.lineRise * Math.max(0, n + 1 - C.lineMany) ** 2); }      // for a line when there are n already
  // A colour no line has yet, or the least used one.
  get nextColor() { const used = new Map(); for (const i of this.roots(this.lines.keys())) { const c = this.lines.get(i).color; used.set(c, (used.get(c) || 0) + 1); } return LINE_COLORS.reduce((a, b) => (used.get(b) || 0) < (used.get(a) || 0) ? b : a); }
  // The existing track, or the cheapest route: a standard 45-degree bend unless another shape clearly saves money on water or ridges.
  planSegment(a, b, kind = 'metro') {
    const old = this.segments.get(segKey(a, b, kind));
    if (old) return { ...old, shared: true, cost: 0 };
    const A = this.stations.get(a), B = this.stations.get(b);
    const key = [A.x, A.y, B.x, B.y].join(); this.plans ||= new Map(); let best = this.plans.get(key);
    if (!best) {
      const rate = (path, ugly = 0) => { const price = this.t.price(path); return { path, price, score: price.total + ugly }; }, pick = list => list.reduce((p, q) => q.score < p.score - 1e-9 ? q : p);
      best = pick(bends(A.x, A.y, B.x, B.y).map(p => rate(p)));
      if (best.price.rivers || best.price.hills) {
        const hits = p => p.price.rivers + p.price.hills, other = detours(A.x, A.y, B.x, B.y).filter(o => o.path.every(([x, y]) => this.t.inside(x, y))).map(o => ({ ...rate(o.path, o.ugly), round: o.round }));
        best = pick([best, ...other.filter(o => !o.round)]);
        best = pick([best, ...other.filter(o => o.round && hits(o) < hits(best))]);      // going round must remove a crossing, not just narrow it
      }
      if (this.plans.size > 20000) this.plans.clear(); this.plans.set(key, best);
    }
    return { a, b, kind, path: best.path, price: best.price, shared: false, cost: this.trackCost(best.price, kind) };
  }
  // Existing track of one kind from a to b, as a list of stations, if it isn't much longer than going straight. `avoid`: stations not to touch.
  trace(a, b, kind, avoid = new Set()) {
    if (this.segments.has(segKey(a, b, kind))) return [a, b];
    const next = new Map(); for (const g of this.segments.values()) if (g.kind === kind) for (const [x, y] of [[g.a, g.b], [g.b, g.a]]) { if (!next.has(x)) next.set(x, []); next.get(x).push([y, g.price.length]); }
    if (!next.has(a) || !next.has(b)) return null;
    const best = new Map([[a, 0]]), from = new Map(), todo = new Set([a]);
    while (todo.size) { const v = [...todo].reduce((p, q) => best.get(q) < best.get(p) ? q : p); todo.delete(v); if (v === b) break; for (const [w, d] of next.get(v)) { const s = best.get(v) + d; if ((w === b || !avoid.has(w)) && s < (best.get(w) ?? Infinity) - 1e-9) { best.set(w, s); from.set(w, v); todo.add(w); } } }
    if (!best.has(b) || best.get(b) > this.planSegment(a, b, kind).price.length * CFG.track.most) return null;
    const out = [b]; while (out[0] !== a) out.unshift(from.get(out[0])); return out;
  }
  // The kind of track a new line should use: one that already covers the whole route, or else the preferred one.
  // Whether to use a way over existing track (from trace) rather than build direct track. choice: 'old' or 'new' if the player chose.
  follows(way, kind, choice) {
    if (!way || way.length < 3) return !!way; if (choice) return choice === 'old'; const p = this.planSegment(way[0], way.at(-1), kind).price, C = CFG.track; let km = 0; for (let i = 1; i < way.length; i++) km += this.segment(way[i - 1], way[i], kind).price.length;
    return km <= p.length * (p.rivers + p.hills ? C.detour : C.near);
  }
  bestKind(ids, prefer = 'metro') { return [prefer, ...Object.keys(TRACKS)].find(k => ids.length > 1 && ids.every((v, i) => !i || this.follows(this.trace(ids[i - 1], v, k), k))) || prefer; }
  // Quote for laying track without a line.
  quoteTrack(ids, kind) {
    const q = { ...this.blank(), track: true, asked: ids, ids, kind, opt: {}, lineId: null }; for (let i = 1; i < ids.length; i++) q.segs.push(this.planSegment(ids[i - 1], ids[i], kind));
    if (ids.length < 2) q.problem = 'Drag to another station'; else if (q.segs.every(s => s.shared)) {      // all there already: another pair of tracks alongside
      const keys = [...new Set(ids.slice(1).map((v, i) => segKey(ids[i], v, kind)))], open = keys.filter(k => this.upgradeCost(this.segments.get(k), 'pair') < Infinity); q.double = open;
      if (!open.length) q.problem = 'This track already has 4 tracks'; else { q.segs = open.map(k => { const g = this.segments.get(k); return { path: g.path, price: g.price, kind, cost: this.upgradeCost(g, 'pair'), shared: false }; }); }
    }
    this.addCosts(q, null); return q;
  }
  blank() { return { segs: [], flat: 0, river: 0, hill: 0, reused: 0, flatCost: 0, riverCost: 0, hillCost: 0, old: 0, oldCost: 0, fee: 0, total: 0, problem: null }; }
  tooManyLines(seg, root) { const on = this.roots(seg.lines || []); return seg.shared && !on.has(root) && on.size >= CFG.segmentLines; }
  addCosts(q, root) {            // adds up q.segs; existing track is free
    for (const s of q.segs) {
      if (this.tooManyLines(s, root)) q.problem ||= `Only ${CFG.segmentLines} lines fit on one track`;
      q.total += s.cost;
      if (s.shared) q.reused += s.price.length; else for (const k of ['flat', 'river', 'hill', 'old']) { q[k] += s.price[k] || 0; q[k + 'Cost'] += (s.price[k + 'Cost'] || 0) * TRACKS[s.kind].rate * (k === 'river' || k === 'hill' ? this.cut('cross') : 1) * (q.double ? this.cut('track') : 1); }
    }
  }
  // Quote for running a line through `ids`. lineId null means a new line. Otherwise ids[0] is a station of that line:
  // from an end station the line is extended; from anywhere else (or with opt.branch) a branch is added.
  // A branch serves trains coming from one side; opt.flip picks the other side. opt.redraw replaces the line's whole route.
  // Missing track is built, of the line's kind (opt.kind for a new line). Stations only passed on the way are listed in q.passes.
  quote(ids, lineId = null, opt = {}) {
    const asked = ids, whole = lineId == null ? null : this.lines.get(this.lines.get(lineId).root), line = opt.redraw ? null : whole, T = line && this.tree(line), kin = line ? this.base(line) : [], kind = opt.kind || whole?.kind || this.bestKind(ids, opt.prefer);
    if (line && !line.loop) while (ids.length > 2 && T.edges.some(([a, b]) => (a === ids[0] && b === ids[1]) || (b === ids[0] && a === ids[1]))) ids = ids.slice(1);      // dragged along the line first: start where it leaves the track
    const q = { ...this.blank(), asked, ids, lineId: whole ? whole.id : null, kind, opt, redraw: !!opt.redraw, passes: [] }, from = ids[0]; let run = [from], can = true;
    if (ids.length < 2) q.problem = 'Drag to another station';
    if (!line && whole) { if (kind !== whole.kind) q.problem = 'A line stays on one kind of track'; } else if (!line) { q.fee = this.lineFee(); }
    else if (line.loop) q.problem = 'This line is a closed loop';
    else if (!T.nodes.has(from)) q.problem = 'Start from a station on this line';
    else {
      q.atEnd = !T.into.has(from) || !T.out.has(from); q.branch = !q.atEnd || !!opt.branch; can = !q.branch && kin.length < 2;
      if (q.branch) {
        const P = i => this.stations.get(i), to = P(ids[1]), turn = o => { const ax = P(from).x - P(o).x, ay = P(from).y - P(o).y, bx = to.x - P(from).x, by = to.y - P(from).y; return -(ax * bx + ay * by) / (Math.hypot(ax, ay) * Math.hypot(bx, by) || 1); };
        const before = T.edges.filter(e => e[1] === from).map(e => e[0]), after = T.edges.filter(e => e[0] === from).map(e => e[1]); q.choice = before.length > 0 && after.length > 0;
        // Trains come from the side with more of the line behind it, unless that means a much sharper turn.
        const beyond = (i, j) => { const seen = new Set(), todo = [from]; while (todo.length) { const v = todo.pop(); for (const e of T.edges) if (e[i] === v && !seen.has(e[j])) { seen.add(e[j]); todo.push(e[j]); } } return seen.size / T.nodes.size; };
        const score = (list, size) => size - 0.5 * Math.min(...list.map(turn));
        q.side = !before.length ? 0 : !after.length ? 1 : to && score(before, beyond(1, 0)) < score(after, beyond(0, 1)) ? 0 : 1; if (q.choice && opt.flip) q.side = 1 - q.side;
        const ends = this.ends(line); q.fee = CFG.cost.branch; if (ends.filter(e => e.side === q.side).length >= CFG.maxEnds) q.problem ||= `No more than ${CFG.maxEnds} end stations on one side`; if (q.atEnd && this.extras(line).length >= CFG.maxExtras) q.problem ||= `No more than ${CFG.maxExtras} extra services on a line`;
        q.partners = [...new Set(kin.filter(o => { const i = o.stops.indexOf(from); return q.side ? i > 0 : i >= 0 && i < o.stops.length - 1; }).map(o => q.side ? o.stops[0] : o.stops[o.stops.length - 1]))];      // ends its trains will run to and from
        run = [...T.nodes];
      } else { q.extend = kin.filter(o => o.stops[0] === from || o.stops[o.stops.length - 1] === from); run = kin.length > 1 ? [...T.nodes] : line.stops[0] === from ? [...line.stops].reverse() : line.stops; }
    }
    const own = new Set(T ? T.edges.map(e => segKey(...e)) : []), visited = new Set(run), n = run.length;
    ids = ids.slice(0, 1).concat(ids.slice(1).flatMap((v, i) => { const way = own.has(segKey(ids[i], v)) ? null : this.trace(ids[i], v, kind, new Set([...visited, ...ids])), use = this.follows(way, kind, opt.track); if (way?.length > 2 && q.other !== 'new') q.other = use ? 'new' : 'old'; if (use) q.passes.push(...way.slice(1, -1)); return use ? way.slice(1) : [v]; })); q.ids = ids;
    for (let i = 1; i < ids.length; i++) {
      const key = segKey(ids[i - 1], ids[i]), closes = can && ids[i] === run[0] && i === ids.length - 1 && n + i - 2 >= 2;
      if (own.has(key)) q.problem ||= 'This line already uses that track'; own.add(key);
      if (visited.has(ids[i]) && !closes) q.problem ||= 'A line can visit each station once';
      visited.add(ids[i]); q.segs.push(this.planSegment(ids[i - 1], ids[i], kind));
    }
    this.addCosts(q, line ? line.root : null); q.total += q.fee;
    return q;
  }

  // ---- building (money is handled by the simulation) ----
  // Real local name: the closest unused one, preferring metro stations over estates.
  localName(x, y) {
    const used = new Set([...this.stations.values()].map(s => s.name)); let best = null, score = 3.2;
    for (const [en, zh, nx, ny, rank] of this.t.map.names || []) { const v = Math.hypot(nx - x, ny - y) + rank * 0.5; if (v < score && !used.has(en)) { score = v; best = [en, zh]; } }
    return best || ['Station ' + this.nextStation, ''];
  }
  // Track close enough for a new station at (x, y) to join, with the exact spot on it.
  trackNear(x, y) {
    let best = null;
    for (const [key, seg] of this.segments) { const p = nearestOnPath(seg.path, x, y); if (p.d <= CFG.station.snap && (!best || p.d < best.d) && this.t.at(p.x, p.y) !== 1) best = { key, seg, ...p }; }
    if (best) { best.all = [...this.segments].filter(([, g]) => { if (g === best.seg) return true; const p = nearestOnPath(g.path, best.x, best.y); return p.d < 0.02 && segKey(g.a, g.b) === segKey(best.seg.a, best.seg.b); }); best.lines = new Set(best.all.flatMap(([, g]) => [...g.lines])); }      // tracks of other kinds on the same route
    return best;
  }
  addStation(x, y, kind = 'small') {
    const [name, zh] = this.localName(x, y);
    const s = { name, zh, decks: Array.from({ length: 1 + STATIONS[kind].floors }, (_, i, F = 1 + STATIONS[kind].floors) => 1 + Math.floor((STATIONS[kind].platforms + F - 1 - i) / F)), cars: CFG.station.length.cars, deck: {}, buses: 0, fed: 0,
      on: 0, off: 0, onLog: [], offLog: [],  id: this.nextStation++, x, y, paid: this.stationCost(x, y, kind), queue: [], crowd: 0, served: 0 };
    stationSize(s); this.stations.set(s.id, s); this.version++; return s;
  }
  // Splits a piece of track at a station standing on it. Every line using the track now stops there.
  split(key, s, along) {
    const seg = this.segments.get(key), len = pathLength(seg.path), parts = [[seg.a, cutPath(seg.path, 0, along)], [seg.b, cutPath(seg.path, along, len).reverse()]];
    this.segments.delete(key);
    for (const [end, path] of parts) this.segments.set(segKey(end, s.id, seg.kind), { a: end, b: s.id, kind: seg.kind, level: seg.level, pairs: seg.pairs, path, price: this.t.price(path), lines: new Set(seg.lines) });
    for (const id of seg.lines) this.insertStop(this.lines.get(id), seg.a, seg.b, s.id);
    this.version++;
  }
  insertStop(line, a, b, sid) {
    const i = line.stops.indexOf(a), j = line.stops.indexOf(b);
    if (Math.abs(i - j) === 1 && !(line.loop && line.stops.length === 2)) line.stops.splice(Math.max(i, j), 0, sid); else line.stops.push(sid);   // else: the closing link of a loop
    if (line.own && Object.keys(line.skips).length) line.skips[sid] = true;      // rapids don't stop at new stations unless told to
  }
  // Quote for pulling the track between two neighbouring stops over to another station. Branches using it move too.
  quoteReroute(lineId, key, sid) {
    const line = this.lines.get(lineId), old = this.segments.get(key), kin = this.family(line).filter(l => old.lines.has(l.id)), segs = [this.planSegment(old.a, sid, old.kind), this.planSegment(sid, old.b, old.kind)];
    const q = { ...this.blank(), reroute: key, sid, ids: [old.a, sid, old.b], asked: [old.a, sid, old.b], opt: {}, kind: old.kind, lineId, kin, segs };
    if (kin.some(l => l.stops.includes(sid))) q.problem = 'This line already goes through there';
    this.addCosts(q, line.root); return q;
  }
  laySegments(q, line) {
    for (const s of q.segs) {
      const key = segKey(s.a, s.b, s.kind);
      if (!this.segments.has(key)) this.segments.set(key, { a: s.a, b: s.b, kind: s.kind, level: 0, path: s.path, price: s.price, lines: new Set() });
      if (line) this.segments.get(key).lines.add(line.id);
    }
  }
  applyReroute(q) {
    const line = this.lines.get(q.lineId), old = this.segments.get(q.reroute);
    for (const l of q.kin) { this.dropSegment(q.reroute, l.id); this.laySegments(q, l); this.insertStop(l, old.a, old.b, q.sid); } this.version++; return line;
  }
  applyQuote(q) {
    if (q.track) { this.laySegments(q, null); this.version++; return null; }
    let line = q.lineId == null ? null : this.lines.get(q.lineId);
    if (q.redraw) { for (const o of this.family(line)) { for (const k of this.lineSegments(o)) this.dropSegment(k, o.id); if (o !== line && !o.own) { line.trains.push(...o.trains); line.rode += o.rode; this.lines.delete(o.id); } } line.stops = [q.ids[0]]; line.loop = false; line.skips = {}; delete line.weights; line.sent = {}; }
    if (q.branch) {
      const T = this.tree(line), chain = q.ids.slice(1).map((v, i) => q.side ? [q.ids[i], v] : [v, q.ids[i]]);
      const stay = q.atEnd ? this.base(line).map(o => [...o.stops]).filter(p => (q.side ? p.at(-1) : p[0]) === q.ids[0]) : [];      // some trains still end here
      for (const i of q.passes) (line.skips ||= {})[i] = true;
      this.laySegments(q, line); this.retile(line, [...T.edges, ...chain]); for (const p of stay) if (this.extras(line).length < CFG.maxExtras) this.addExtra(line, 'short', p.filter(i => this.calls(line, i) || i === q.ids[0])); return line;
    }
    if (!line) {
      const nums = new Set([...this.lines.values()].map(l => l.num)); let num = 1; while (nums.has(num)) num++;
      line = { id: this.nextLine, root: this.nextLine++, num, kind: q.kind, name: 'Line ' + num, color: this.nextColor, stops: [q.ids[0]], loop: false, trains: [], load: 0, rode: 0, rodeLog: [] };
      this.lines.set(line.id, line);
    }
    for (const i of q.passes) (line.skips ||= {})[i] = true;
    const follow = q.extend ? this.extras(line).filter(o => o.stops[0] === q.ids[0] || o.stops.at(-1) === q.ids[0]) : [];      // extra services that ran to this end go on to the new one
    for (const o of follow) if (Object.keys(o.skips).length) for (const i of q.ids.slice(1, -1)) o.skips[i] = true; else for (const i of q.passes) o.skips[i] = true;
    for (const l of [...q.extend || [line], ...follow]) {
      this.laySegments(q, l); const more = q.ids.slice(1);
      if (l.stops.length > 1 && q.ids[0] === l.stops[0]) l.stops.unshift(...more.reverse()); else l.stops.push(...more);
      if (!l.own && l.stops.length > 3 && l.stops[0] === l.stops[l.stops.length - 1]) { l.loop = true; l.stops.pop(); }
    }
    this.version++; if (line.loop || q.redraw) this.refit(line);
    return line;
  }
  // Track stays when a line leaves it. Removing unused track returns half of its flat part, nothing for crossings or upgrades.
  trackRefund(key) { const g = this.segments.get(key); return g.price.flatCost * TRACKS[g.kind].rate * CFG.refund; }
  get unused() { return [...this.segments].filter(([, g]) => !g.lines.size).map(([k]) => k); }
  dropSegment(key, lineId) { this.segments.get(key).lines.delete(lineId); }
  lineSegments(line) {
    const out = []; for (let i = 0; i + 1 < line.stops.length; i++) out.push(segKey(line.stops[i], line.stops[i + 1], line.kind));
    if (line.loop) out.push(segKey(line.stops[line.stops.length - 1], line.stops[0], line.kind));
    return out;
  }
  trainRefund(t) { const k = TRAINS[t.type]; return (k.cost + k.car * (t.cars - CFG.train.startCars)) * CFG.refund; }
  allSegments(l) { return new Set(this.family(l).flatMap(o => this.lineSegments(o))); }
  removeLine(id) { for (const l of this.family(this.lines.get(id))) { for (const k of this.lineSegments(l)) if (this.segments.has(k)) this.dropSegment(k, l.id); this.lines.delete(l.id); } this.version++; }
  // Track removed by cutting one stop off an end station, or its whole branch back to the junction.
  trimPlan(l, end, whole) {
    const T = this.tree(l), gone = []; let v = end;
    for (;;) { const last = T.into.has(end), e = T.edges.find(e => !gone.includes(e) && (last ? e[1] : e[0]) === v); if (!e) break; gone.push(e); v = last ? e[0] : e[1]; if (!whole || T.edges.filter(e => !gone.includes(e) && e.includes(v)).length !== 1) break; }
    return { T, gone };
  }
  trim(l, end, whole) {
    const { T, gone } = this.trimPlan(l, end, whole); this.retile(this.lines.get(l.root), T.edges.filter(e => !gone.includes(e)));
  }
  // Cuts the last stop off one end. A closed loop is opened instead.
  shorten(id, end) {
    const l = this.lines.get(id);
    if (l.loop) {
      const first = l.stops[0], last = l.stops[l.stops.length - 1]; this.dropSegment(segKey(last, first, l.kind), id); l.loop = false;
      for (const o of this.extras(l)) { const i = o.loop ? 0 : o.stops.indexOf(first); if (i > 0 && o.stops[i - 1] === last) { const gone = i * 2 > o.stops.length ? o.stops.slice(i) : o.stops.slice(0, i); for (const v of gone) o.skips[v] = true; o.stops = o.stops.filter(v => !gone.includes(v)); } }      // a short run across the opening keeps its longer part
    }
    else { const [a, b] = end === 'start' ? l.stops : l.stops.slice(-2); this.dropSegment(segKey(a, b, l.kind), id); if (end === 'start') l.stops.shift(); else l.stops.pop(); }
    this.version++; this.refit(l);
  }
  // A line may run through a station without stopping: its first service keeps { stationId: true } in `skips` for all main services,
  // extra services have their own. Trains always stop where they end, so a skipped stop that becomes an end is served.
  isEnd(line, sid) { return this.base(line).some(o => o.stops[0] === sid || (!o.loop && o.stops[o.stops.length - 1] === sid)); }
  calls(line, sid) { return line.own ? !line.skips[sid] || line.stops[0] === sid || !line.loop && line.stops[line.stops.length - 1] === sid : !this.lines.get(line.root).skips?.[sid] || this.isEnd(line, sid); }
  through(sid) { return [...this.lines.values()].filter(l => l.stops.includes(sid)); }                      // stopping or not
  passing(sid) { const here = this.through(sid); return [...new Set(here.map(l => l.root))].filter(r => !here.some(l => l.root === r && this.calls(l, sid))).map(r => this.lines.get(r)); }      // lines with no train stopping here
  nextCall(line, i, d) { do i = this.nextIndex(line, i, d); while (i >= 0 && !this.calls(line, line.stops[i])); return i; }
  servicesAt(sid) { return this.through(sid).filter(l => this.calls(l, sid)); }
  linesAt(sid) { const seen = new Set(); return this.servicesAt(sid).filter(l => !seen.has(l.root) && seen.add(l.root)); }      // branches count once
  removeStation(id) { this.stations.delete(id); this.version++; }
  // decks[i]: platforms on floor i. deck[line root]: the floors a line uses, main floor first. New lines take the least busy
  // floor. Unless the player has chosen floors here (s.manual), floors no line needs go to the lines with the fewest.
  assignDecks() {
    for (const l of this.lines.values()) if (l.skips) for (const k in l.skips) if (!(l.own ? [l] : this.base(l)).some(o => o.stops.includes(+k))) delete l.skips[k];      // the line no longer goes there
    for (const s of this.stations.values()) {
      const here = this.linesAt(s.id), ids = new Set(here.map(l => l.root)); for (const k in s.deck) if (!ids.has(+k)) delete s.deck[k];
      for (const l of here) if (s.deck[l.root] === undefined) s.deck[l.root] = [this.freeDeck(s)];
      this.spreadDecks(s);
    }
  }
  // Size is just a label for what the station has, however it got there.
  grade(s) { return Object.keys(STATIONS).filter(k => s.floors >= STATIONS[k].floors && s.platforms >= STATIONS[k].platforms).pop(); }
  gradeCost(s, kind) {           // price of the parts still missing
    const K = STATIONS[kind], U = CFG.station; let m = 0; for (let p = s.platforms; p < K.platforms; p++) m += U.platforms.cost[p]; for (let f = s.floors; f < K.floors; f++) m += U.floor.cost[f]; return m * this.cut('station');
  }
  spreadDecks(s) {
    const lines = Object.values(s.deck); if (s.manual || !lines.length) return; for (const d of lines) d.length = 1;
    for (let i = 0; i < s.decks.length; i++) if (!this.onDeck(s, i)) lines.reduce((a, b) => b.length < a.length ? b : a).push(i);
  }
  // Seconds to change from one line to another here: quick if they share a floor, otherwise by stairs.
  change(s, from, to) {
    const C = CFG.change, a = s.deck[from], b = s.deck[to]; if (from === to || !a || !b) return C.same;
    let gap = Infinity; for (const i of a) for (const j of b) gap = Math.min(gap, Math.abs(i - j)); return gap ? C.stairs + C.perFloor * gap : C.same;
  }
  onDeck(s, i) { return Object.values(s.deck).filter(d => d.includes(i)).length; }
  freeDeck(s) { const busy = i => Object.values(s.deck).filter(d => s.manual ? d.includes(i) : d[0] === i).length - s.decks[i]; let best = 0; for (let i = 1; i < s.decks.length; i++) if (busy(i) < busy(best)) best = i; return best; }
  // Trains spread over all the line's floors: its best floor counts in full, each other floor adds the platforms no other line needs.
  boardSpeed(s, lineId) {
    const P = CFG.station.platforms, on = s.deck[lineId] || [0], full = i => (1 + (s.decks[i] - 1) * P.speed) / (1 + P.share * Math.max(0, this.onDeck(s, i) - s.decks[i])), spare = i => Math.max(0, s.decks[i] - (this.onDeck(s, i) - 1)) * P.speed;
    const best = on.reduce((a, b) => full(b) > full(a) ? b : a); return full(best) + on.reduce((m, j) => m + (j === best ? 0 : spare(j)), 0);
  }
  // Whether trains of this line can overtake each other in a station: it needs two platforms that no other line takes up, on any floor.
  canPass(sid, line) { const s = this.stations.get(sid); return (s.deck[line.root] || [0]).reduce((m, i) => m + Math.max(0, s.decks[i] - Math.max(0, this.onDeck(s, i) - 1)), 0) >= 2; }
  // Platform length, in cars. A train can use as many cars as fit at every station where it may stop: those of all services it takes turns on.
  carsAt(sid) { return this.stations.get(sid).cars || CFG.station.length.cars; }
  stopsFor(line, type) { const F = this.fleet(line), kin = F.pools ? F.pools.get(F.home(type)).kin : F.kin; return [...new Set(kin.flatMap(o => this.called(o)))]; }
  fitFor(line, type) { return Math.min(...this.stopsFor(line, type).map(i => this.carsAt(i))); }
  longerCost(sid, cars) { const L = CFG.station.length; let c = 0; for (let k = this.carsAt(sid); k < cars; k++) c += L.cost[k - L.cars] ?? Infinity; return c * this.cut('station'); }
  // The cheapest way to let some of a line's trains be longer, or use all their cars: { cars, short: stations to change, cost, type }, or null.
  longerPlan(line) {
    const out = []; for (const type of new Set(this.fleet(line).trains.map(t => t.type))) { const cars = this.fitFor(line, type) + 1; if (cars > TRAINS[type].maxCars) continue; const short = this.stopsFor(line, type).filter(i => this.carsAt(i) < cars); out.push({ type, cars, short, cost: short.reduce((m, i) => m + this.longerCost(i, cars), 0) }); }
    return out.sort((a, b) => a.cost - b.cost)[0] || null;
  }
  capacity(sid) { const s = this.stations.get(sid); return this.room(s?.floors || 0, s?.platforms || 0) + CFG.station.length.room.slice(0, (s?.cars || 0) - CFG.station.length.cars > 0 ? s.cars - CFG.station.length.cars : 0).reduce((m, v) => m + v, 0) + CFG.station.perExtraLine * Math.min(CFG.station.extraLines, Math.max(0, this.linesAt(sid).length - 1)); }
  room(floors, platforms = 0) { const C = CFG.station, sum = (list, n) => list.slice(0, n).reduce((m, r) => m + r, 0); return C.capacity + sum(C.floor.room, floors) + sum(C.platforms.room, platforms); }

  // ---- service ----
  segment(a, b, kind) { return this.segments.get(segKey(a, b, kind)); }
  running(line) { return this.fleet(line).rate.get(line.id) > 0; }
  lineSpeed(line) { return this.pool(line).speed; }          // the slowest of the trains that share its services sets the pace
  rideTime(a, b, speed, stop = true, kind) { return this.segment(a, b, kind).price.length / speed + (stop ? CFG.train.dwell + CFG.train.perPassenger * 5 : 0); }
  tripTime(line, v) {            // end to end and back, or twice round a loop: a train there serves only one direction, so its time counts double
    let t = 0; const n = line.stops.length;
    for (let i = 0; i + 1 < n; i++) t += this.rideTime(line.stops[i], line.stops[i + 1], v, this.calls(line, line.stops[i + 1]), line.kind);
    return line.loop ? 2 * (t + this.rideTime(line.stops[n - 1], line.stops[0], v, true, line.kind)) : 2 * t + 2 * CFG.train.turn;
  }
  roundTrip(line) { return this.fleet(line).cycle; }
  headway(line) {                // seconds between trains of this service in one direction
    return this.running(line) ? 1 / this.fleet(line).rate.get(line.id) / (this.oneWay(line) ? 2 : 1) : Infinity;
  }
  // The only train going round a loop runs in one direction, twice as often as planned for two.
  oneWay(line) { return line.loop ? this.ringTrains(line).length === 1 && this.ringTrains(line)[0].dir : 0; }
  ringTrains(line) { return this.pool(line).kin.filter(o => o.loop).flatMap(o => o.trains); }
  trunkHeadway(line) { const F = this.fleet(line); return line.loop && F.kin.length === 1 ? this.headway(line) : 1 / F.top; }
  // Track capacity is in trains per second in one direction, shared by every line on that piece.
  trackLimit(g, at = g) { return CFG.track.limit[at.level || 0] * (at.pairs || 1) / CFG.train.minGap; }
  trackUse(g, not = null) { let u = 0; for (const r of this.roots(g.lines)) if (r !== not) { const R = this.lines.get(r), F = this.fleet(R); u += F.used * F.on.get(segKey(g.a, g.b, g.kind)) / F.cycle; } return u; }
  // How many slots each piece has for a line's trains of a line's track, next to those of other lines. `levels` tries out upgrades.
  slots(line, levels = new Map()) {
    const F = this.fleet(line); return [...F.on].map(([key, share]) => { const g = this.segments.get(key), other = this.trackUse(g, line.root); return { key, g, other, n: Math.max(other ? 0 : 1, Math.floor((this.trackLimit(g, levels.get(key)) - other) * F.cycle / share + 1e-9)) }; }).sort((a, b) => a.n - b.n);
  }
  maxTrains(line, levels) { return this.slots(line, levels)[0].n; }
  // Two ways to fit more trains: 'closer' together, or another 'pair' of tracks alongside. `at` tries out a state of the track.
  upgradeCost(g, what, at = g) { const C = CFG.track; return what === 'pair' ? (at.pairs || 1) < C.pairs ? this.trackCost(g.price, g.kind) * this.cut('track') : Infinity : (C.signals[at.level || 0] ?? Infinity) * this.cut('track'); }
  nextUpgrade(g, at = g) { return this.upgradeCost(g, 'closer', at) <= this.upgradeCost(g, 'pair', at) && this.upgradeCost(g, 'closer', at) < Infinity ? 'closer' : 'pair'; }      // the cheaper step
  fits(line, type) {
    const F = this.fleet(line), plan = this.planFleet(line, [{ type, delay: 0 }]); if (plan.pools) return [...plan.on].every(([k, on]) => { const g = this.segments.get(k), other = this.trackUse(g, line.root); return plan.used * on / plan.cycle + other <= this.trackLimit(g) + 1e-9; });
    const max = this.maxTrains(line); return F.used + slotsOf(type) <= max + 1e-9 || (!F.trains.length && max >= 1); }      // a first train needs just one slot
  // The cheapest set of track upgrades that makes room for at least one more train: { levels, cost, max }, or null.
  raisePlan(line) {
    const levels = new Map(), want = Math.ceil(Math.max(this.maxTrains(line), this.fleet(line).used)) + 1; let cost = 0;
    for (;;) { const s = this.slots(line, levels)[0]; if (s.n >= want) return { levels, cost, max: s.n }; const at = levels.get(s.key) || { level: s.g.level || 0, pairs: s.g.pairs || 1 }, what = this.nextUpgrade(s.g, at), c = this.upgradeCost(s.g, what, at); if (c === Infinity) return null; cost += c; levels.set(s.key, what === 'pair' ? { ...at, pairs: at.pairs + 1 } : { ...at, level: at.level + 1 }); }
  }
  // Moving a whole line to another kind of track: existing track is used, its own track is converted for the difference, shared track is built anew.
  kindPlan(line, kind) {
    const out = []; let cost = 0; for (const key of this.allSegments(line)) { const g = this.segments.get(key), to = segKey(g.a, g.b, kind), mine = this.roots(g.lines).size === 1, how = this.segments.has(to) ? 'use' : mine ? 'convert' : 'build'; out.push({ key, to, g, how }); cost += how === 'use' ? 0 : how === 'convert' ? this.convertCost(g, kind) : this.trackCost(g.price, kind); }
    return { list: out, cost, misfits: this.fleet(line).trains.filter(t => !TRACKS[kind].trains.includes(t.type)).length };
  }
  convertCost(g, kind) { return Math.max(0, TRACKS[kind].rate - TRACKS[g.kind].rate) * g.price.total * (g.pairs || 1); }
  applyKind(line, kind) {
    for (const { key, to, g, how } of this.kindPlan(line, kind).list) {
      if (how === 'convert') { this.segments.delete(key); g.kind = kind; this.segments.set(to, g); continue; }
      if (how === 'build') this.segments.set(to, { a: g.a, b: g.b, kind, level: 0, path: g.path, price: g.price, lines: new Set() });
      for (const o of this.family(line)) if (g.lines.delete(o.id)) this.segments.get(to).lines.add(o.id);
    }
    for (const o of this.family(line)) o.kind = kind; this.version++;
  }
  // Stop index after `i` in direction d, or -1 at the end of the line.
  nextIndex(line, i, d) { const n = line.stops.length, j = i + d; return line.loop ? (j + n) % n : j >= 0 && j < n ? j : -1; }

  // Expected travel times to every station. wait[d][s]: from the platform of s to station d.
  // ride[d][line][dir][i]: already on a train of that line leaving stop i in that direction.
  // `feel` holds what crowding adds on each stretch, by 'line|a>b': `slow` multiplies the ride, `queue` is extra waiting to board.
  buildRoutes() {
    const feel = this.feel ||= new Map(), felt = (l, a, b) => feel.get(`${l.root}|${a}>${b}`);
    const lines = [...this.lines.values()].filter(l => l.stops.length > 1 && this.running(l)), at = new Map();
    const info = lines.map(l => ({ l, stop: l.stops.map(s => this.calls(l, s)), speed: this.lineSpeed(l), wait: this.headway(l) / 2, dirs: this.oneWay(l) ? [this.oneWay(l)] : [1, -1] }));
    for (const o of info) for (const d of o.dirs) o.l.stops.forEach((s, i) => { if (!o.stop[i]) return; const j = this.nextIndex(o.l, i, d); if (!at.has(s)) at.set(s, []); at.get(s).push({ id: o.l.id, root: o.l.root, d, i, f: 1 / (2 * o.wait), queue: j < 0 ? 0 : felt(o.l, s, o.l.stops[j])?.queue || 0 }); });
    for (const o of info) o.leg = Object.fromEntries([1, -1].map(d => [d, o.l.stops.map((s, i) => { const j = this.nextIndex(o.l, i, d); return j < 0 ? 0 : this.rideTime(s, o.l.stops[j], o.speed, o.stop[j], o.l.kind) * (felt(o.l, s, o.l.stops[j])?.slow || 1); })]));
    const routes = new Map(), hop = new Map([...at].map(([s, list]) => [s, [...new Set(list.map(o => o.root))].map(from => [`${s}|${from}`, new Map(list.map(o => [o.root, CFG.transfer + this.change(this.stations.get(s), from, o.root)]))])]));
    for (const dest of this.stations.keys()) {
      const wait = new Map([[dest, 0]]), after = new Map(), ride = new Map(info.map(({ l }) => [l.id, { 1: new Array(l.stops.length).fill(Infinity), '-1': new Array(l.stops.length).fill(Infinity) }]));
      for (let changed = true, guard = 0; changed && guard < 200; guard++) {
        changed = false;
        for (const { l, leg, dirs, stop } of info) for (const d of dirs) {
          const r = ride.get(l.id)[d], n = l.stops.length;
          for (let k = 0; k < n * (l.loop ? 2 : 1); k++) {     // walk against the direction of travel
            const i = d === 1 ? (2 * n - 1 - k) % n : k % n, j = this.nextIndex(l, i, d);
            if (j < 0) continue;
            const s = l.stops[j], off = !stop[j] ? Infinity : s === dest ? 0 : after.get(`${s}|${l.root}`) ?? Infinity;
            const v = leg[d][i] + Math.min(off, r[j]);
            if (v < r[i] - 1e-9) { r[i] = v; changed = true; }
          }
        }
        // Expected time from the platform: board the first train that beats waiting for a better one. Frequencies add up.
        for (const [s, list] of at) {
          if (s === dest) continue; const open = list.map(o => [ride.get(o.id)[o.d][o.i] + o.queue, o.f, o.root]).filter(o => o[0] < Infinity); if (!open.length) continue;
          const expect = use => { use.sort((a, b) => a[0] - b[0]); let f = 0, sum = 0.5, best = Infinity; for (const [t, g] of use) { if (t >= best) break; f += g; sum += g * t; best = sum / f; } return best; };
          const best = expect(open.slice()); if (best < (wait.get(s) ?? Infinity) - 1e-9) { wait.set(s, best); changed = true; }
          for (const [key, walk] of hop.get(s)) { const v = expect(open.map(([t, f, r]) => [t + walk.get(r), f, r])); if (v < (after.get(key) ?? Infinity) - 1e-9) { after.set(key, v); changed = true; } }     // the same, for people changing from another line
        }
      }
      routes.set(dest, { wait, ride, after });
    }
    this.routes = routes;
    return routes;
  }
}
