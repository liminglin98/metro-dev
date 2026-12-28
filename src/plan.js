// Where the city goes, decided by the seed before a run starts. Ordinary growth unlocks a random district bordering the
// built-up city. Projects usually land beyond that border and open a district of their own, which the city can grow from too.
import { CFG, paced } from './config.js';
import { makeRng } from './rng.js';

const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
// Two districts are neighbours when no third one lies between them (inside the circle that spans the two).
export function neighbours(centres) {
  return new Map(centres.map(a => [a, centres.filter(b => b !== a && !centres.some(c => c !== a && c !== b && gap(a, c) ** 2 + gap(b, c) ** 2 < gap(a, b) ** 2))]));
}
export function planCity(map, seed, pace) {
  const rng = makeRng((seed ^ 0x2545f491) >>> 0), G = paced(pace, 'growth'), P = paced(pace, 'projects'), L = CFG.unlock, all = map.centres, next = neighbours(all);
  const start = all.filter(c => c.week === 0), open = new Set(start), opens = {}, projects = [], towns = [], grows = all.some(c => c.week > 0), sites = [...map.projects || []], used = {}; let last = null, before = null;
  const near = o => Math.min(...[...open].map(c => gap(c, o))), border = () => all.filter(c => !open.has(c) && (next.get(c).some(n => open.has(n)) || towns.some(t => next.get(t).includes(c))));
  const home = s => all.filter(c => gap(c, s) < L.around).sort((a, b) => gap(a, s) - gap(b, s))[0];      // the district a site belongs to, if any
  const unlock = (c, day) => { open.add(c); opens[c.name] = day; };
  if (grows) for (let n = Math.round(sites.length * (1 - L.sites)); n > 0; n--) sites.splice(Math.floor(rng() * sites.length), 1);
  // The pace is the same in every run; only the places change.
  const slots = all.filter(c => c.week > 0).map(c => ({ day: Math.max(3, Math.round((c.week * (G.stretch + G.late * c.week / 10) + rng.range(-L.jitter, L.jitter)) * CFG.weekDays)) }));
  if (P.on && sites.length) for (let w = P.first; w < 60; w += P.every) slots.push({ day: Math.round((w + rng.range(-P.jitter, P.jitter)) * CFG.weekDays), project: true });
  slots.sort((a, b) => a.day - b.day || !!b.project - !!a.project); slots.forEach((s, i) => { if (i && s.day <= slots[i - 1].day && !s.project) s.day = slots[i - 1].day + 1; }); slots.sort((a, b) => a.day - b.day); let owed = 0;
  for (const { day, project } of slots) {
    if (!project) {
      if (owed) { owed--; continue; }                       // a project already opened a district in this one's place
      const from = border().length ? border() : all.filter(c => !open.has(c)), c = from[rng.pick(from.map(c => Math.exp(-near(c) / L.fade)))]; if (c) unlock(c, day); continue;
    }
    const reach = L.reach + L.perWeek * (day / CFG.weekDays - P.first), edge = new Set(border());
    const fits = sites.filter(s => s.type === 'festival' && home(s) ? open.has(home(s)) : !start.length || near(s) <= reach).map(s => { const c = home(s), fresh = c && !open.has(c); return { s, c: fresh && s.type !== 'festival' ? c : null, leap: s.type !== 'festival' && (c ? fresh && !edge.has(c) : start.length > 0 && near(s) > L.around) }; });
    const span = L.span + L.wider * (day / CFG.weekDays - P.first), close = before ? fits.filter(o => gap(before, o.s) <= span) : fits, pool = close.length ? close : fits;      // not from one end of the map to the other
    let from = pool.filter(o => o.s.type !== last); if (!from.length) from = pool; if (!from.length) continue;
    if (rng() < L.leap && from.some(o => o.leap)) from = from.filter(o => o.leap);
    const { s, c, leap } = from[rng.pick(from.map(o => Math.exp(-(before ? gap(before, o.s) : 0) / L.close) / (1 + 3 * (used[o.s.type] || 0))))], type = s.type; before = s;      // kinds not seen yet and nearer sites are likelier
    sites.splice(sites.indexOf(s), 1); used[type] = (used[type] || 0) + 1; last = type; let own = c;
    if (!c && grows && !home(s) && type !== 'festival') { own = { ...L.town, name: s.name, zh: s.zh, x: s.x, y: s.y, week: 99, town: true }; towns.push(own); next.set(own, neighbours([...all, own]).get(own)); }
    projects.push({ site: s, open: day, leap, district: own?.name || null }); if (own) { unlock(own, day); owed++; }
  }
  let day = slots.at(-1)?.day || 0; for (let from; (from = all.filter(c => !open.has(c))).length;) unlock((border().length ? border() : from)[0], day += CFG.weekDays);      // whatever is left, long after most runs end
  return { opens, projects, towns };
}
