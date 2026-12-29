// Neighbourhoods, residents with a fixed home and workplace, and the gravity model that links them.
import { CFG, paced } from './config.js';
import { TWISTS } from './deals.js';

// Kinds of destination a resident can be tied to.
export const KINDS = ['jobs', 'campus'];

export function makeTiles(terrain) {
  const S = CFG.tile.size, tiles = [];
  const nx = Math.floor(terrain.w / S), ny = Math.floor(terrain.h / S);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const jit = k => { const v = Math.sin(i * 127.1 + j * 311.7 + k * 74.7) * 43758.5453; return (v - Math.floor(v) - 0.5) * 0.5; };   // fixed scatter, so it doesn't look like a grid
    const x = (i + 0.5 + (j % 2 ? 0.25 : -0.25) + jit(1)) * S, y = (j + 0.5 + jit(2)) * S;
    // Move off the water or ridge if a dry spot is close, otherwise leave the tile out.
    let spot = null, best = Infinity;
    for (let b = -4; b <= 4; b++) for (let a = -4; a <= 4; a++) {
      const px = x + a * 0.11, py = y + b * 0.11, d = a * a + b * b;
      if (d < best && terrain.inside(px, py) && [[0, 0], [0.16, 0], [-0.16, 0], [0, 0.16], [0, -0.16]].every(([u, v]) => terrain.at(px + u, py + v) === 0)) { best = d; spot = [px, py]; }
    }
    if (spot) tiles.push({ id: tiles.length, x: spot[0], y: spot[1], homes: 0, jobs: 0, campus: 0, shops: 0, taken: { jobs: 0, campus: 0 }, stranded: [], inbound: [], crowd: 0, coming: 0, bus: 0, busIn: 0, near: [], pull: { homes: 0, jobs: 0 }, goal: { homes: 0, jobs: 0 }, held: null, name: '', zh: '', access: [], centre: null });
  }
  const names = terrain.map.names || [];
  for (const t of tiles) {
    t.near = tiles.filter(o => o !== t && Math.hypot(o.x - t.x, o.y - t.y) < CFG.tile.size * 1.6);
    let best = Infinity; for (const [en, zh, x, y, rank] of names) { const v = Math.hypot(x - t.x, y - t.y) + rank * 0.25; if (v < best) { best = v; t.name = en; t.zh = zh; } }
  }
  return tiles;
}

export class Demand {
  constructor(sim) {
    this.sim = sim; this.tiles = makeTiles(sim.terrain); this.residents = [];
    this.centres = [...sim.map.centres, ...sim.plan.towns].map(c => this.district(c, sim.plan.opens[c.name] ?? null));
  }
  district(c, opens) {
    for (const k of this.sim.twists || []) if (TWISTS[k].belt) {      // jobs gather in the middle and homes at the edge
      const B = TWISTS[k].belt, core = this.sim.map.centres.filter(c => c.week === 0), mid = v => core.reduce((m, o) => m + o[v], 0) / core.length, inner = !core.length || Math.hypot(c.x - mid('x'), c.y - mid('y')) < B.near, h = inner ? B.less : B.more, j = inner ? B.more : B.less;
      c = { ...c, homes: c.homes * h, growH: c.growH * h, jobs: c.jobs * j, growJ: c.growJ * j };
    }
    const near = this.around(c, c.r);
    for (const o of near) if (o.w > (o.t.centreW || 0)) { o.t.centreW = o.w; o.t.centre = c.name; }
    return { ...c, opens, near, open: false, pull: { homes: 0, jobs: 0 } };
  }
  // Days between new towns. A city that sits on a surplus expands faster; saving up to a week's income changes nothing.
  get townPace() {
    const most = paced(this.sim.start, 'growth').towns, N = CFG.newTown, w = this.sim.history.at(-1); if (!most || !w) return most;
    const weeks = this.sim.money / Math.max(1, w.fares + w.land + w.grant + (w.rent || 0)), k = Math.max(0, Math.min(1, (weeks - N.surplus[0]) / (N.surplus[1] - N.surplus[0]))); return most - (most - N.fastest) * k;
  }
  // Once the ordinary districts have run out, the city plans a new town every so often, on empty land at its edge.
  planTown(day) {
    const every = this.townPace, N = CFG.newTown, map = this.sim.map, T = this.sim.terrain; if (!every || day < CFG.growth.again * CFG.weekDays) return;
    const held = new Set((this.sim.projects?.list || []).map(p => p.district)), soon = c => !c.late && !c.open && !held.has(c.name) && this.openDay(c) < day + N.notice; if      // districts that wait for a project don't count: they can be weeks away
    (this.centres.some(soon)) return;
    if (this.nextTown) { this.townDue = 1 - Math.max(0, this.nextTown - day) / every; this.nextTown = 0; }      // saves from when the pace was fixed
    this.townDue = (this.townDue ?? 1) + 1 / every; if (this.townDue < 1) return; this.townDue = 0;
    const gap = (a, x, y) => Math.hypot(a.x - x, a.y - y), built = this.centres.filter(c => c.open), taken = new Set(this.centres.map(c => c.name));
    const spots = (map.names || []).filter(([en, , x, y]) => !taken.has(en) && x > 2 && y > 2 && x < T.w - 2 && y < T.h - 2 && this.centres.every(c => gap(c, x, y) > N.apart) && built.some(c => gap(c, x, y) < N.reach) && this.tiles.filter(t => gap(t, x, y) < N.town.r * 1.4).length >= N.spots);
    const i = spots.length ? this.sim.rng.pick(spots.map(([, , x, y]) => Math.exp(-Math.min(...built.map(c => gap(c, x, y))) / CFG.unlock.fade))) : -1; if (i < 0) return;
    const [name, zh, x, y] = spots[i], c = this.district({ ...N.town, name, zh, x, y, week: 99, town: true, late: true }, day + N.notice); this.centres.push(c); this.sim.emit('town', { c, rich: every < paced(this.sim.start, 'growth').towns - 0.5 });
  }

  around(c, r) {                 // neighbourhoods near a place, with weights falling off with distance
    const T = this.sim.terrain, near = this.tiles.map(t => ({ t, d: Math.hypot(t.x - c.x, t.y - c.y) })).filter(o => o.d < r * 1.7)
      .map(o => ({ t: o.t, w: Math.exp(-((o.d / r) ** 2)) * (T.blocked(c.x, c.y, o.t.x, o.t.y) ? 0.05 : 1) }));
    if (!near.some(o => o.w > 0.2)) { const t = this.tiles.reduce((a, b) => Math.hypot(a.x - c.x, a.y - c.y) < Math.hypot(b.x - c.x, b.y - c.y) ? a : b); near.push({ t, w: 1 }); }
    return near;
  }

  // Straight-line bus estimate, or the metro if it is quicker.
  travelTime(a, b) {
    const d = Math.hypot(a.x - b.x, a.y - b.y), bus = d * CFG.busPace;
    if (d < CFG.walkTrip) return bus;
    const m = this.sim.bestRoute(a, b);
    return m ? Math.min(bus, m.time) : bus;
  }
  chooseWork(home, kind) {
    const w = this.tiles.map(t => { const free = t[kind] - t.taken[kind]; return free > 0 ? free * Math.exp(-this.travelTime(home, t) / CFG.demand.tau) : 0; });
    const i = this.sim.rng.pick(w); return i < 0 ? null : this.tiles[i];
  }
  chooseShop(from) {
    const w = this.tiles.map(t => t.shops > 0 && t !== from ? t.shops * Math.exp(-this.travelTime(from, t) / CFG.demand.tau) : 0);
    const i = this.sim.rng.pick(w); return i < 0 ? null : this.tiles[i];
  }

  // Adds whole units one at a time. Growth spreads outwards: a spot is likelier next to what is already built.
  add(centre, key, amount) {
    centre.carry ||= {}; centre.carry[key] = (centre.carry[key] || 0) + amount;
    const built = t => t.homes + t.jobs + t.campus + t.coming;
    while (centre.carry[key] >= 1) {
      centre.carry[key]--;
      let t = null, best = -1;
      for (const o of centre.near) {
        const around = o.t.near.reduce((m, n) => m + built(n), built(o.t)), have = o.t[key] + (key === 'homes' ? o.t.coming : 0);
        const v = o.w * (1 + 2 * (o.t.pull[key] || 0)) * (0.12 + Math.min(1, around / 14)) / (have + 1.5) * this.sim.rng.range(0.65, 1.35); if (v > best) { best = v; t = o.t; }
      }
      if (key === 'homes') { (this.pending ||= []).push(t); t.coming++; } else t[key]++;
    }
  }
  settle() {                     // new residents move in once there is somewhere to work
    const wait = this.pending || []; this.pending = [];
    const free = KINDS.map(k => this.tiles.reduce((s, t) => s + Math.max(0, t[k] - t.taken[k]), 0));
    for (const home of wait) {
      const kind = this.sim.rng() < free[1] / Math.max(1, free[0] + free[1]) ? 'campus' : 'jobs';
      const work = this.chooseWork(home, kind);
      if (!work) { this.pending.push(home); continue; }
      const D = CFG.demand, r = this.sim.rng;
      home.homes++; home.coming--; work.taken[kind]++; free[KINDS.indexOf(kind)]--;
      const am = r.range(...D.morning), pm = r.range(...D.evening);
      this.residents.push({ id: this.residents.length, home, work, kind, at: home, state: 'idle', am, pm, next: this.sim.nextTime(am), goal: null, dest: null, timer: 0 });
    }
  }
  start() { for (const c of this.centres) if (c.week === 0) { c.open = true; c.since = -99; this.release(c, 1); } this.settle(); }
  release(c, share) { for (const k of ['jobs', 'campus', 'shops', 'homes']) if (c[k]) this.add(c, k, c[k] * share); }
  // Baseline growth, once a day: a new district fills up over about a week, then keeps growing.
  daily(day) {
    this.planTown(day); this.updatePull(); let led = 0;
    const G = paced(this.sim.start, 'growth'), wk = day / CFG.weekDays, quick = this.sim.rate('grow'), base = quick * G.ramp * (1 + G.accel * wk + G.boost * Math.exp(-wk / G.fade)) / CFG.weekDays, surge = quick * G.ramp * G.surge * Math.max(0, wk - G.again) / CFG.weekDays;
    const towns = this.centres.filter(c => c.late && c.open), share = Math.min(CFG.newTown.most, towns.length * CFG.newTown.takes), moved = { h: 0, j: 0 }; for (const c of this.centres) if (c.open && !c.late) { moved.h += c.growH * surge * share / towns.length || 0; moved.j += c.growJ * surge * share / towns.length || 0; }
    for (const c of this.centres) {
      if (!c.open) { if (day < this.openDay(c)) continue; c.open = true; c.since = day; this.sim.emit('district', c); }
      const age = day - c.since; if (age < G.settle && c.since >= 0) this.release(c, 1 / G.settle);
      const grown = c.since < 0 ? 1 : Math.min(1, age / 21), f = (base + (c.late ? 0 : surge * (1 - share))) * grown;
      const h = c.growH * f + (c.late ? moved.h * grown : 0), j = c.growJ * f + (c.late ? moved.j * grown : 0), eh = h * c.pull.homes, ej = j * c.pull.jobs; led += eh + ej;
      this.add(c, 'homes', h + eh); this.add(c, 'jobs', j + ej); this.add(c, 'shops', 0.25 * f);
      if (c.campus) this.add(c, 'campus', 1.5 * f);
    }
    if (led > 0) this.sim.landValue(led);
    this.fringe();
    this.settle(); this.remember();
  }
  // Stations also start development on land no district reaches: the better the connection, the faster. Crowding stops it,
  // like all metro-led growth. It pays no land value, or stations in empty fields would pay for themselves.
  fringe() {
    const O = CFG.pull.open, reach = new Map(); for (const c of this.centres) if (c.open) for (const o of c.near) reach.set(o.t, Math.max(reach.get(o.t) || 0, o.w));
    for (const t of this.tiles) {
      const free = 1 - Math.min(1, (reach.get(t) || 0) / 0.4), room = Math.max(0, 1 - (t.homes + t.jobs + t.campus + t.coming) / O.full); if (!(free * room > 0) || !this.sim.served(t)) continue;
      t.carry ||= { homes: 0, jobs: 0 }; for (const k of ['homes', 'jobs']) { t.carry[k] += O[k] * free * room * t.pull[k] / CFG.pull.cap / CFG.weekDays || 0; if (t.carry[k] >= 1) { t.carry[k]--; if (k === 'homes') { (this.pending ||= []).push(t); t.coming++; } else t.jobs++; } }
    }
  }
  // Homes and jobs of the last seven days, so the map can show what is new. It has no effect on the game.
  remember() { for (const t of this.tiles) if (t.past || t.homes + t.jobs) (t.past ||= []).push([t.homes, t.jobs]) > 8 && t.past.shift(); this.daysSeen = Math.min(8, (this.daysSeen || 0) + 1); }
  gain(t, days = 7) { const back = Math.min(days + 1, this.daysSeen || 0), p = !t.past ? [t.homes, t.jobs] : t.past[t.past.length - back] || [0, 0]; return { homes: Math.max(0, t.homes - p[0]), jobs: Math.max(0, t.jobs - p[1]) }; }
  // Per district (by name) and for the whole city ('').
  get gains() { const m = new Map([['', { homes: 0, jobs: 0 }]]); for (const t of this.tiles) if (t.homes + t.jobs) { const g = this.gain(t); for (const k of ['', t.centre]) if (k != null) { const o = m.get(k) || { homes: 0, jobs: 0 }; o.homes += g.homes; o.jobs += g.jobs; m.set(k, o); } } return m; }
  // Market access, once a day. Homes are pulled by the jobs people can reach, jobs by the residents who can reach them.
  updatePull() {
    const P = CFG.pull, tau = CFG.demand.tau, sim = this.sim, live = this.tiles.filter(t => t.homes + t.jobs + t.campus > 0), k = 1 - Math.exp(-1 / P.lag);
    for (const t of this.tiles) {
      const on = t.access.filter(a => sim.inService.has(a.s)); t.held = null; let gh = 0, gj = 0;
      if (on.length && P.cap > 0) {
        let h0 = 0, h1 = 0, j0 = 0, j1 = 0;
        for (const o of live) {
          const d = Math.hypot(o.x - t.x, o.y - t.y), bus = d * CFG.busPace, m = d < CFG.walkTrip ? null : sim.bestRoute(t, o), w0 = Math.exp(-bus / tau), w1 = m && m.time < bus ? Math.exp(-m.time / tau) : w0, work = o.jobs + o.campus;
          h0 += work * w0; h1 += work * w1; j0 += o.homes * w0; j1 += o.homes * w1;
        }
        const best = on.map(a => sim.net.stations.get(a.s)).reduce((a, b) => (b.peak || 0) < (a.peak || 0) ? b : a), calm = t.crowd > 0 ? 0 : Math.max(0, Math.min(1, (P.calm[1] - (best.peak || 0)) / (P.calm[1] - P.calm[0])));
        if (calm < 1) t.held = t.crowd > 0 ? t : best;
        gh = h0 ? P.cap * calm * Math.min(1, Math.log(h1 / h0) / P.full) : 0; gj = j0 ? P.cap * calm * Math.min(1, Math.log(j1 / j0) / P.full) : 0;
      }
      t.goal.homes = gh; t.goal.jobs = gj; t.pull.homes += (gh - t.pull.homes) * k; t.pull.jobs += (gj - t.pull.jobs) * k;
    }
    for (const c of this.centres) { let w = 0, h = 0, j = 0; for (const o of c.near) { w += o.w; h += o.w * o.t.pull.homes; j += o.w * o.t.pull.jobs; } c.pull = { homes: h / w, jobs: j / w }; }
  }
  openDay(c) { if (c.week > 0 && c.opens !== undefined) return c.opens ?? Infinity; return Math.round(c.week * CFG.growth.stretch * CFG.weekDays); }
  // Rectangle around the districts that are open or about to open.
  region(day) {
    const m = CFG.region.margin, r = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const c of this.centres) if (c.open || day >= this.openDay(c) - CFG.region.notice) { r.x0 = Math.min(r.x0, c.x - c.r - m); r.y0 = Math.min(r.y0, c.y - c.r - m); r.x1 = Math.max(r.x1, c.x + c.r + m); r.y1 = Math.max(r.y1, c.y + c.r + m); }
    for (const p of this.sim.projects?.list || []) { if (p.stage === 'secret' && day < p.tell - CFG.region.lead) continue; const e = 1 + m; r.x0 = Math.min(r.x0, p.x - e); r.y0 = Math.min(r.y0, p.y - e); r.x1 = Math.max(r.x1, p.x + e); r.y1 = Math.max(r.y1, p.y + e); }
    const T = this.sim.terrain; if (r.x0 === Infinity) return { x0: 0, y0: 0, x1: T.w, y1: T.h };
    return { x0: Math.max(0, r.x0), y0: Math.max(0, r.y0), x1: Math.min(T.w, r.x1), y1: Math.min(T.h, r.y1) };
  }
  reconsider() {                 // a few residents change jobs each week, following travel times
    for (const p of this.residents) {
      if (p.state !== 'idle' || p.at !== p.home || p.project || this.sim.rng() > CFG.demand.reconsider) continue;
      p.work.taken[p.kind]--;
      const w = this.chooseWork(p.home, p.kind) || p.work;
      p.work = w; w.taken[p.kind]++;
    }
  }
}
