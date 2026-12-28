// City projects: announced shocks from outside, such as a rail station or a new commercial centre. The seed decides
// which happen, where and when. Uses its own dice, so the rest of the city's schedule is the same with or without them.
import { CFG } from './config.js';
import { makeRng } from './rng.js';

export const PROJECTS = {
  commerce: { name: 'Commercial centre', icon: '商', color: '#c2417c', jobs: 1, moved: 1 / 3, shops: 8, about: p => `${p.size} jobs, a third moved from other centres, and new shops` },
  rail: { name: 'High-speed rail station', icon: '铁', color: '#2b6cb0', visitors: 1, staff: 6, bursts: [0.12, 0.3, 0.5, 0.66], about: p => `Up to ${p.size} visitors a day, arriving in groups` },
  airport: { name: 'Airport expansion', icon: '航', color: '#2b6cb0', visitors: 1, staff: 10, about: p => `Up to ${p.size} visitors a day, all day long` },
  campus: { name: 'University campus', icon: '学', color: '#7a4fb5', campus: 1, shops: 2, about: p => `${p.size} student places, with homes for half of them` },
  industry: { name: 'Industrial park', icon: '工', color: '#8a5a2b', jobs: 1, moved: 0, rush: { am: [0.15, 0.2], pm: [0.55, 0.6] }, about: p => `${p.size} jobs that all start and finish at the same time` },
  festival: { name: 'Festival', icon: '节', color: '#d9731a', lasts: 7, shops: 60, about: () => 'Draws people from everywhere for one week' },
};
const clamp = (v, [lo, hi]) => Math.round(Math.max(lo, Math.min(hi, v)));

export class Projects {
  constructor(sim) {
    this.sim = sim; this.rng = makeRng((sim.seed ^ 0x5bd1e995) >>> 0); this.list = []; this.visitors = []; this.nextId = 1;
    for (const { site: s, open, leap, district } of sim.plan.projects) this.list.push({ ...s, ...PROJECTS[s.type], type: s.type, place: s.name, id: this.nextId++, open, leap, district, tell: open - CFG.projects.notice, stage: 'secret', size: 0, sent: 0, carry: 0, todo: 0, paid: 0 });
  }
  get shown() { return this.list.filter(p => p.stage !== 'secret'); }
  get planned() { return this.list.filter(p => p.stage === 'planned'); }
  get festival() { return this.list.some(p => p.type === 'festival' && p.stage === 'open'); }

  // One at a time: a project needs attention until the metro serves it or its coaches stop. Until then, and for a short
  // rest afterwards, everything still secret moves back a day at a time, with the districts it brings.
  busy(p, day) { return p.stage === 'planned' || (p.stage === 'open' && (p.lasts ? day < p.open + p.lasts : !this.sim.served(p.tile) && day < p.open + CFG.projects.coaches)); }
  wait(day) {
    if (this.list.some(p => this.busy(p, day))) this.lastBusy = day;
    const later = this.list.filter(p => p.stage === 'secret'); if (this.lastBusy === undefined || day - this.lastBusy >= CFG.projects.rest || !later.some(p => day >= p.tell)) return;
    for (const p of later) { p.tell++; p.open++; const c = p.district && this.sim.demand.centres.find(c => c.name === p.district); if (c && !c.open && c.opens != null) c.opens = Math.max(c.opens, p.open); }
  }
  daily(day) {
    const { sim } = this, P = CFG.projects; this.wait(day);
    for (const p of this.list) {
      if (p.stage === 'secret' && day >= p.tell) {
        p.stage = 'planned'; const n = sim.residents.length; p.size = p.visitors ? clamp(n * P.visitors, P.visitorRange) : clamp(n * P.jobs, P.jobRange);
        p.site = sim.demand.around(p, P.radius); p.tile = p.site.map(o => o.t).reduce((a, b) => Math.hypot(a.x - p.x, a.y - p.y) < Math.hypot(b.x - p.x, b.y - p.y) ? a : b); sim.emit('project', { p, what: 'planned' });
      }
      if (p.stage === 'planned' && day >= p.open) {
        p.stage = 'open'; p.todo = p.jobs ? p.size : p.staff || 0; if (p.shops) p.tile.shops += p.shops; p.tile.project = p; for (const o of p.site) if (!p.lasts && (o.t === p.tile || o.w > 0.15)) o.t.coaches = p.open + P.coaches;
        const own = p.district && sim.demand.centres.find(c => c.name === p.district); if (own) for (const o of own.near) if (o.t.homes + o.t.jobs === 0 || o.w > 0.15) o.t.coaches = Math.max(o.t.coaches || 0, p.open + P.coaches);      // the new district it brings is covered too
        if (p.visitors) { p.tile.hall = Math.ceil(p.size * P.hall); p.tile.taxis = Math.ceil(p.size * P.taxis); }
        if (!p.lasts && sim.served(p.tile)) { p.paid = P.bonus; sim.money += P.bonus; }
        sim.emit('project', { p, what: 'open' });
      }
      if (p.stage !== 'open') continue; const age = day - p.open;
      if (p.lasts && age >= p.lasts) { p.stage = 'over'; p.tile.shops -= p.shops; p.tile.project = null; sim.emit('project', { p, what: 'over' }); continue; }
      if (p.campus && age < P.ramp) { const c = p.crew ||= { near: p.site }; sim.demand.add(c, 'campus', p.size / P.ramp); sim.demand.add(c, 'homes', p.size / 2 / P.ramp); }
      p.sent = 0; p.carry += (p.jobs ? p.size : p.staff || 0) / P.ramp; while (p.carry >= 1 && p.todo > 0) { p.carry--; p.todo--; this.hire(p); }
    }
  }
  // A new job goes to someone who already lives in the city. `moved` of their old jobs disappear; the rest wait for newcomers.
  hire(p) {
    const { sim, rng } = this, D = sim.demand, t = p.visitors ? p.tile : p.site[rng.pick(p.site.map(o => o.w / (1 + o.t.jobs / 12)))].t; t.jobs++;
    const free = sim.residents.filter(r => r.kind === 'jobs' && r.state === 'idle' && r.at === r.home && !r.project), some = Array.from({ length: Math.min(40, free.length) }, () => free[Math.floor(rng() * free.length)]);
    const r = some[rng.pick(some.map(r => Math.exp(-D.travelTime(r.home, t) / CFG.demand.tau)))]; if (!r) return;
    r.work.taken.jobs--; if (rng() < (p.moved || 0)) r.work.jobs--; r.work = t; t.taken.jobs++; r.project = p.id;
    if (p.rush) { r.am = rng.range(...p.rush.am); r.pm = rng.range(...p.rush.pm); r.next = sim.nextTime(r.am); }
  }
  // Visitors arrive at a rail station or airport, make one trip into the city, and leave the way they came.
  step() {
    const { sim, rng } = this, P = CFG.projects;
    for (const p of this.list) if (p.stage === 'open' && p.visitors) {
      const grown = Math.max(0.15, Math.min(1, (sim.time / CFG.day - p.open) / P.ramp)), part = sim.dayPart, done = p.bursts ? p.bursts.filter(b => part >= b).length / p.bursts.length : Math.max(0, Math.min(1, (part - 0.06) / 0.76));
      const on = sim.served(p.tile), can = t => !on || sim.bestRoute(p.tile, t) || Math.hypot(t.x - p.tile.x, t.y - p.tile.y) < CFG.walkTrip;      // with metro at the site, they go where it can take them
      for (const due = Math.floor(p.size * grown * done + 1e-9); p.sent < due; p.sent++) {
        const to = sim.tiles[rng.pick(sim.tiles.map(t => t === p.tile || !(t.jobs + t.shops) || !can(t) ? 0 : (t.jobs + 3 * t.shops) * Math.exp(-Math.hypot(t.x - p.x, t.y - p.y) / P.reach)))]; if (!to) break;
        const v = { visitor: p.id, home: p.tile, work: to, kind: 'visit', at: p.tile, state: 'idle', next: sim.time, goal: null, dest: null, timer: 0 }; this.visitors.push(v); sim.depart(v, to, true);
      }
    }
    if (this.visitors.some(v => v.gone)) this.visitors = this.visitors.filter(v => !v.gone);
  }
}
