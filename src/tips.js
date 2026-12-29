// Short tips during play: each explains one thing the first time it matters, then never again (kept in the settings).
// One at a time, with at least a day between them; urgent ones come at once.
import { CFG } from './config.js';
import { isZh } from './i18n.js';
import { btn, el } from './ui.js';

const line = l => ({ line: l.root }), station = s => ({ station: s.id }), roots = sim => [...sim.net.lines.values()].filter(l => l.id === l.root);
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
// The part of a line that is full while another part is nearly empty, which is what short runs are for
function uneven(sim, l) {
  if (l.loop || l.stops.length < 5 || sim.net.family(l).length > 1 || sim.net.fleet(l).trains.length < 3) return false;
  const load = l.stops.slice(1).map((b, i) => Math.max(sim.fullness(l.root, l.stops[i], b), sim.fullness(l.root, b, l.stops[i]))), top = Math.max(...load);
  return top > 0.6 && Math.min(load[0], load.at(-1)) < top * 0.35;
}
// A group of homes a bus could reach but walkers can't
function busStop(sim) {
  for (const s of sim.net.stations.values()) {
    if (s.buses || !sim.inService.has(s.id)) continue;
    const near = sim.tiles.filter(t => t.homes && !t.access.length && gap(s, t) <= CFG.feeder.reach && !sim.walkBlocked(s, t)); if (near.reduce((n, t) => n + t.homes, 0) >= 8) return s;
  }
}
// when(sim): where it applies now ({ line }, { station }, { tile, x, y } or { x, y }), or nothing
export const TIPS = [
  { id: 'crowd', urgent: true, title: 'This station is overcrowded', when: sim => { const x = sim.troubles().find(x => x.over && x.kind === 'station'); return x && station(x.o); },
    text: () => ['Open the station to see which line people are waiting for, then open that line and press Why is it crowded?', 'Quick fixes: add a train, or lengthen one. A bigger station only buys time.'] },
  { id: 'stuck', urgent: true, title: 'People cannot travel from here', when: sim => { const x = sim.troubles().find(x => x.over && x.kind !== 'station'); return x && { tile: x.o.id, x: x.o.x, y: x.o.y }; },
    text: () => ['Homes and workplaces both need a station in reach, and the lines have to connect. The warning on the left says what is missing.', 'Build a station, connect the lines, or add a feeder bus.'] },
  { id: 'full', title: 'This line is almost full', when: sim => { const l = roots(sim).find(l => sim.busiest(l).v > 0.85); return l && line(l); },
    text: () => ['Lengthening trains is the cheapest way to carry more people, because longer trains take no extra room on the track.', 'After that, add trains, or build a second line where most people travel.'] },
  { id: 'short', title: 'Try short runs', when: sim => { const l = roots(sim).find(l => uneven(sim, l)); return l && line(l); },
    text: () => ['This line is full in one part and nearly empty at an end. With short runs, some trains turn back early and serve only the busy part.', 'Open the line, press Add short runs and rapids, then choose Short run.'] },
  { id: 'track', title: 'No room for more trains', when: sim => { const l = roots(sim).find(l => sim.net.fleet(l).trains.length > 1 && sim.net.fleet(l).used + 1 > sim.net.maxTrains(l)); return l && line(l); },
    text: () => ['Track can only take so many trains, shared by all lines on it.', 'Raise train limit in the line panel lets trains run closer together, or adds a second pair of tracks.'] },
  { id: 'bus', title: 'Feeder buses reach further', when: sim => { const s = sim.day >= 5 && busStop(sim); return s && station(s); },
    text: () => ['Some homes near this station are too far away to walk. A feeder bus brings those people in, and is cheaper than a new station with track.', `Each bus costs ${CFG.feeder.cost}, then ${CFG.feeder.weekly} every week. Buses cannot cross rivers or mountains.`] },
  { id: 'change', title: 'Your lines meet here', when: sim => { const s = [...sim.net.stations.values()].find(s => sim.net.roots(sim.net.linesAt(s.id).map(l => l.id ?? l)).size > 1); return s && station(s); },
    text: () => ['Passengers can now change trains here. That takes time, and they fill the waiting room while they do it.', 'Lines on one floor are quick to change between. Separate floors give each line more room.'] },
  { id: 'project', title: 'A big project is coming', when: sim => { const p = sim.projects.planned[0]; return p && { tile: p.tile.id, x: p.x, y: p.y }; },
    text: () => ['The card on the left counts down to its opening day. Have a station with trains in reach by then, and you get a bonus.', 'It brings many passengers at once, so leave room on that line.'] },
  { id: 'district', title: 'A new district opens soon', when: sim => { const day = sim.time / CFG.day, c = day > 6 && sim.demand.centres.find(c => !c.open && sim.demand.openDay(c) - day < 5 && sim.demand.openDay(c) > day && ![...sim.net.stations.values()].some(s => gap(s, c) < CFG.station.walk)); return c && { x: c.x, y: c.y }; },
    text: () => ['Its people will need a station soon after it opens. Good metro access also makes a district grow faster, which earns you money.', 'Extend a line by dragging from its end to a new station.'] },
  { id: 'rich', title: 'You have money to spare', when: sim => sim.day >= 10 && sim.money >= 50 && {},
    text: () => ['Spend it before the crowds come: a line to a new district, or a second route around your busiest stretch.', 'Keep about 15 in hand for emergencies.'] },
];

export class Tips {
  constructor(game) { this.game = game; this.card = document.getElementById('coach'); this.now = null; this.sim = null; this.next = 0; }
  get seen() { return this.game.settings.seen; }
  mark(id, on) { this.game.change('seen', on ? [...new Set([...this.seen, id])] : this.seen.filter(x => x !== id)); }
  // The first tip that applies; before its day has come, only an urgent one
  find(sim, seen, early = false) { for (const tip of TIPS) if (!seen.includes(tip.id) && (tip.urgent || !early)) { const at = tip.when(sim); if (at) return { tip, at }; } return null; }
  open(tip, at) { this.now = { tip, at }; this.sig = null; this.mark(tip.id, true); this.game.sound.play('step'); }
  close() { this.now = null; this.next = this.game.sim.time + CFG.day; this.hide(); }
  hide() { if (this.shown) { this.shown = false; this.card.hidden = true; this.card.classList.remove('tip'); document.body.classList.remove('lesson'); } }
  update() {
    const g = this.game, sim = g.sim;
    if (g.tutorial.on) { this.now = null; this.shown = false; this.card.classList.remove('tip'); this.sim = null; return; }
    if (this.sim !== sim) { this.sim = sim; this.now = null; this.next = sim.time + CFG.day; this.checked = 0; }      // another game: start quietly
    if (g.home || g.menu.open || sim.over || !g.settings.hints) { if (!g.menu.open) this.now = null; return this.hide(); }
    if (sim.time - this.checked >= 1 && !(this.now?.tip.urgent)) {      // about once a second of play
      this.checked = sim.time; const found = this.find(sim, this.seen, !!this.now || sim.time < this.next);
      if (found) { if (this.now) this.mark(this.now.tip.id, false); this.open(found.tip, found.at); }      // what an urgent tip replaces comes back later
    }
    if (!this.now) return this.hide();
    const { tip, at } = this.now, sig = tip.id + isZh(); if (sig === this.sig && this.shown) return; this.sig = sig; this.shown = true;
    this.card.hidden = false; this.card.classList.add('tip'); document.body.classList.add('lesson');
    this.card.replaceChildren(el('small', {}, 'Tip'), el('h2', {}, tip.title), ...tip.text().map(t => el('p', {}, t)), el('div', {}, btn('Got it', () => this.close(), { className: 'go' }), Object.keys(at).length ? btn('Show me', () => this.show(at)) : ''));
  }
  show(at) {
    const g = this.game, net = g.sim.net;
    if (at.line !== undefined) { const l = net.lines.get(at.line); if (l) { g.setTool('pan'); g.select(null); g.pickLine(l.id); } return; }
    const s = at.station !== undefined ? net.stations.get(at.station) : at; if (!s) return;
    g.setTool('pan'); g.look(s); if (at.station !== undefined) g.show('station', at.station); else if (at.tile !== undefined) g.show('tile', at.tile);
  }
}
