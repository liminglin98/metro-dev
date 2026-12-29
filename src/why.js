// Why is a line crowded? Explains it from what really happened: every train that ran in the last three days is
// recorded with its passengers, where they got on, where they are going, and who was left on the platform.
import { CFG, TRAINS } from './config.js';

const DAYS = 3, add = (m, k, n = 1) => m.set(k, (m.get(k) || 0) + n);
const clock = sim => sim.time / CFG.day % 1;      // part of the day that has passed
const blank = () => ({ runs: new Map(), left: new Map() });
const book = sim => sim.book ||= { today: blank(), past: [], since: sim.time };       // saves from before this existed start empty

export function noteRun(sim, line, t, cap) {      // a train sets off from t.at to t.to
  const R = book(sim).today.runs, k = `${line.root}|${t.at}>${t.to}`, h = Math.floor(clock(sim) * 24);
  let r = R.get(k); if (!r) R.set(k, r = { n: 0, trips: 0, seats: 0, hours: Array.from({ length: 24 }, () => [0, 0]), from: new Map(), to: new Map(), via: new Map() });
  r.n += t.pax.length; r.trips++; r.seats += cap; r.hours[h][0] += t.pax.length; r.hours[h][1] += cap;
  for (const p of t.pax) { if (p.board) add(r.from, p.board); add(r.to, p.goal); if (p.hop) add(r.via, p.hop); }
}
export function noteLeft(sim, line, s) { add(book(sim).today.left, `${line.root}|${s.id}`); }
export function closeBook(sim) { const b = book(sim); b.past = [b.today, ...b.past].slice(0, DAYS - 1); b.today = blank(); }

function gather(sim, key) {       // one stretch in one direction, over all recorded days
  const out = { n: 0, trips: 0, seats: 0, hours: Array.from({ length: 24 }, () => [0, 0]), from: new Map(), to: new Map(), via: new Map() }, b = book(sim);
  for (const d of [b.today, ...b.past]) { const r = d.runs.get(key); if (!r) continue; for (const k of ['n', 'trips', 'seats']) out[k] += r[k]; r.hours.forEach((h, i) => { out.hours[i][0] += h[0]; out.hours[i][1] += h[1]; }); for (const k of ['from', 'to', 'via']) for (const [id, n] of r[k]) add(out[k], id, n); }
  return out;
}
// days on record, at most the last three
const span = sim => sim.time / CFG.day - Math.max(sim.day - DAYS + 1, (book(sim).since ?? (book(sim).since = sim.time)) / CFG.day);
const top = (m, all, ok) => [...m].filter(([id]) => ok(id)).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([id, n]) => ({ id, share: n / all }));

// { a, b, load, hours, from, to, left, reasons }, or null when too little has been recorded yet. Reasons come most important first.
export function whyCrowded(sim, line) {
  const net = sim.net, hot = sim.busiest(line); if (!hot.a) return null;
  const r = gather(sim, `${line.root}|${hot.a}>${hot.b}`), back = gather(sim, `${line.root}|${hot.b}>${hot.a}`); if (r.n < 20 || r.trips < 8) return null;      // a few trains say little
  const F = net.fleet(line), name = i => net.stations.get(i).name, pc = v => Math.round(v * 100), here = i => net.stations.has(i), hours = Array.from({ length: 12 }, (_, i) => { const [a, b] = [r.hours[i * 2], r.hours[i * 2 + 1]]; return a[1] + b[1] ? (a[0] + b[0]) / (a[1] + b[1]) : null; });      // by two hours; null: no train ran
  const from = top(r.from, r.n, here), to = top(r.to, r.n, here), via = [...r.via].filter(([id]) => net.lines.has(id)).sort((x, y) => y[1] - x[1]), changed = via.reduce((m, [, n]) => m + n, 0) / r.n;
  const b = book(sim), days = Math.max(0.2, span(sim)), left = new Map(); for (const d of [b.today, ...b.past]) for (const [k, n] of d.left) { const [root, id] = k.split('|').map(Number); if (root === line.root && here(id)) add(left, id, n); }
  const why = [], say = (weight, title, text) => why.push({ weight, title, text });
  if (to[0]?.share >= 0.25) { const near = sim.tiles.filter(t => t.access.some(a => a.s === to[0].id)), jobs = near.reduce((m, t) => m + t.jobs, 0); say(to[0].share * 1.3, 'Many people share one destination', `${pc(to[0].share)}% are going to ${name(to[0].id)}, which has ${jobs} jobs in reach`); }
  if (from[0]?.share >= 0.35 && from[0].share < 0.995) say(from[0].share, 'Many people get on at one station', `${pc(from[0].share)}% got on at ${name(from[0].id)}`);
  if (changed >= 0.3) say(changed, 'Other lines feed into it', `${pc(changed)}% changed from another line, most of them from ${net.lines.get(via[0][0]).name}`);
  // Rush hour: how much of the traffic falls in the three busiest hours in a row
  let peak = 0, at = 0; for (let h = 0; h < 24; h++) { const s = [0, 1, 2].reduce((m, i) => m + r.hours[(h + i) % 24][0], 0); if (s > peak) { peak = s; at = h; } }
  if (peak / r.n >= 0.25 && days >= 1 && r.trips >= 12) say(peak / r.n * 1.4, 'Everyone travels at the same time', `${pc(peak / r.n)}% travel between ${at}:00 and ${(at + 3) % 24}:00`);
  const other = back.seats ? back.n / back.seats : 0, mine = r.n / r.seats; if (other < mine * 0.65) say(1 - other / mine, 'The crowd goes one way', `Trains are ${pc(mine)}% full in this direction on average, but ${pc(other)}% coming back`);
  const max = net.maxTrains(line), tight = net.slots(line)[0], shared = [...net.roots(tight.g.lines)].filter(i => i !== line.root).map(i => net.lines.get(i).name), cars = F.trains.reduce((m, t) => m + t.cars, 0), most = F.trains.reduce((m, t) => m + TRAINS[t.type].maxCars, 0);
  if (hot.v > 0.6) {
    if (F.used + 1 <= max) F.used < max * 0.75 && say(1 - F.used / max + 0.2, 'Few trains for this many people', `It runs ${F.used} of the ${max} train slots its track allows`);
    else say(0.5, 'No room for more trains', `The track from ${name(tight.g.a)} to ${name(tight.g.b)} is full` + (shared.length ? `, shared with ${shared.join(' and ')}` : ''));
    const long = net.longerPlan(line); if (cars < most && !sim.growable(line).length && long) say(0.6 * (1 - cars / most) + 0.15, 'Short platforms', `${long.short.length} stations only take trains of ${long.cars - 1} cars`);
    else if (cars < most) say(0.6 * (1 - cars / most) + 0.1, 'Short trains', `They have ${cars} of ${most} possible carriages`);
  }
  const slow = [...net.tree(line).nodes].filter(i => net.calls(line, i)).map(i => [i, net.boardSpeed(net.stations.get(i), line.root)]).sort((x, y) => x[1] - y[1])[0];
  if (slow && slow[1] < 0.95) say(0.45 * (1 - slow[1]) + 0.1, 'Slow boarding', `At ${name(slow[0])}, boarding runs at ${pc(slow[1])}% speed because lines share a platform`);
  return { a: hot.a, b: hot.b, load: hot.v, trips: r.trips, hours, from, to, left: [...left].map(([id, n]) => ({ id, n: n / days })).filter(o => o.n >= 1).sort((x, y) => y.n - x.n).slice(0, 4), reasons: why.sort((x, y) => y.weight - x.weight).slice(0, 5) };
}
