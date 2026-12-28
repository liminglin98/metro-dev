// The guided first game: a card says what to do, rings show where, and each step ends when the player has done it.
// It is a real game in Chongqing with a fixed seed, so it can simply be played on afterwards. Not autosaved until then.
import { CFG, TRACKS } from './config.js';
import { isZh } from './i18n.js';
import { btn, el } from './ui.js';

export const LESSON = { city: 'chongqing', seed: 4 };
const TOOL = n => `#tools button:nth-of-type(${n})`, RIDERS = 5;
const touch = () => matchMedia('(pointer: coarse)').matches;

export class Tutorial {
  constructor(game) { this.game = game; this.on = false; this.card = document.getElementById('coach'); this.rings = []; this.steps = this.plan(); }
  start() { this.on = true; this.at = 0; this.sig = this.framed = null; document.body.classList.add('lesson'); }
  stop() { if (!this.on) return; this.on = false; this.card.hidden = true; document.body.classList.remove('lesson'); this.ring([]); }
  next() { this.at++; this.steps[this.at].enter?.(); }

  // What the player has built so far
  get places() { return this.game.sim.demand.centres.slice(0, 3); }
  stopAt(c) { return [...this.game.sim.net.stations.values()].map(s => ({ s, d: Math.hypot(s.x - c.x, s.y - c.y) })).filter(o => o.d < 1).sort((a, b) => a.d - b.d)[0]?.s; }
  get stops() { return this.places.map(c => this.stopAt(c)).filter(Boolean); }
  joins(ids) { return this.stops.length === 3 && this.stops.every(s => ids.includes(s.id)); }
  get line() { const net = this.game.sim.net; return [...net.lines.values()].find(l => this.joins(net.family(l).flatMap(o => o.stops))); }
  get trains() { const l = this.line; return l ? this.game.sim.net.family(l).flatMap(o => o.trains).length : 0; }

  plan() {
    const g = this.game, play = '[data-speed="1"]', rest = () => { g.setTool('pan'); g.select(null); };
    return [
      { title: 'Welcome', text: () => ['You run the metro of a growing city. Orange buildings are homes, blue ones are workplaces. People need a station at both ends of their trip.', touch() ? 'Drag to move the map, and pinch to zoom.' : 'Drag to move the map, and scroll to zoom.'], next: 'Start', aims: () => [] },
      { title: 'Build three stations', count: () => [this.stops.length, 3], done: () => this.stops.length === 3, cost: () => CFG.cost.station,
        text: () => [g.tool === 'station' ? touch() ? 'Tap a ringed place to look, then tap again to build.' : 'Click each ringed place on the map.' : 'Open Stations and choose the small one.', 'A station serves everyone within walking distance.'],
        aims: () => g.tool === 'station' ? this.places.filter(c => !this.stopAt(c)) : [g.tray === 'station' ? '[data-size="small"]' : TOOL(1)] },
      { title: 'Connect them with a line', enter: rest, done: () => !!this.line, cost: () => 0,
        text: () => [g.quote && !g.drawing ? this.joins(g.quote.ids) ? 'The bar at the bottom shows the price. Press Build.' : 'The line has to reach all three stations. Press Cancel and draw it again, or press Build and extend it from its end.' : g.tool === 'line' ? 'Press on a station at one end, and drag through the others without letting go.' : 'Choose New line.', 'Crossing rivers and mountains costs much more than flat ground.'],
        aims: () => g.quote && !g.drawing ? [this.joins(g.quote.ids) ? '#quote .go' : null].filter(Boolean) : g.tool === 'line' ? this.stops : [TOOL(3)] },
      { title: 'Track and trains go together', next: 'Next', enter: () => { if (g.tray !== 'train') g.openTray('train'); },
        text: () => ['Light track is cheap and takes small Light trains. Good for quiet areas.', 'Metro track takes Standard trains, and Heavy ones that carry more but run slower. Good for busy areas.', 'Fast track costs the most and takes Express trains. Good for long distances.', 'You choose the track when you draw a line, and can convert it later.'], aims: () => ['#tray'] },
      { title: 'Add two trains', count: () => [Math.min(2, this.trains), 2], done: () => this.trains >= 2, cost: () => 4,
        text: () => [g.active == null ? 'Select your line in the list on the right.' : g.tray === 'train' ? 'Press the ringed train twice to add two to your line.' : 'Open Trains.', 'More trains mean shorter waits.'],
        aims: () => [g.active == null ? `[data-line="${this.line?.root}"]` : g.tray === 'train' ? `[data-kind="${TRACKS[this.line?.kind || 'metro'].trains[0]}"]` : TOOL(4)] },
      { title: 'Start the clock', enter: rest, count: () => [Math.min(RIDERS, g.sim.delivered), RIDERS], done: () => g.sim.delivered >= RIDERS,
        text: () => [g.speed ? 'Your trains are running. Wait for the first passengers to arrive.' : 'You can build while the game is paused. Press the play button when you are ready.', touch() ? 'The buttons next to it make time go faster.' : 'Space pauses, and 1, 2 and 3 set the speed.'],
        aims: () => g.speed ? [] : [play] },
      { title: 'Look inside a station', enter: () => { rest(); g.setSpeed(0); }, done: () => g.selected?.type === 'station', text: () => [touch() ? 'Tap one of your stations.' : 'Click one of your stations.'], aims: () => this.stops },
      { title: 'Keep an eye on waiting', next: 'Next', text: () => ['This panel shows how many people are waiting and how many fit. You can make the station bigger here.', 'If it stays too full, add trains to the line, make them longer, or build a second line.'], aims: () => ['#panel'] },
      { title: 'How a game ends', enter: rest, next: 'Next', text: () => ['When a place is overcrowded, a red ring starts to close around it, and a warning appears here on the left.', 'If a ring closes, the game is over. Fix the problem and the ring opens again.'], aims: () => [] },
      { title: 'Grow with the city', next: 'Next', text: () => ['You earn money from fares, and get a grant every week. New districts keep opening, and big projects are announced early.', 'Build there before the crowds come, but keep some money for emergencies.'], aims: () => ['.money'] },
      { title: 'You are ready', next: 'Keep playing', enter: () => g.change('taught', true), text: () => ['This is now a normal game. Can you keep the city moving?', 'Short tips will explain other things when you need them. How to play in the menu has the details.'], aims: () => [], last: true },
    ];
  }

  update() {
    if (!this.on) return; const g = this.game, hide = g.home || g.menu.open || !!g.sim.over; this.card.hidden = hide; if (hide) return this.ring([]);
    if (this.steps[this.at].done?.()) { this.next(); g.sound.play('step'); }
    const s = this.steps[this.at], text = s.text(), count = s.count?.(), broke = s.cost && !s.done() && g.sim.money < s.cost() && !g.sim.stored('standard').length, poor = g.quote && !g.drawing && g.quote.total > g.sim.money, stuck = broke || poor, sig = [this.at, isZh(), text.join(), count, stuck].join('|');
    if (sig !== this.sig) {
      this.sig = sig; const go = () => { if (s.last) { this.stop(); g.setSpeed(1); } else this.next(); };
      this.card.replaceChildren(el('small', {}, `Tutorial, step ${this.at + 1} of ${this.steps.length}`), el('h2', {}, s.title, count ? el('b', {}, `${count[0]} / ${count[1]}`) : null), ...text.map(t => el('p', {}, t)), stuck ? el('p', { className: 'bad' }, 'There is not enough money left for this. Start the tutorial again.') : '',
        el('div', {}, s.next ? btn(s.next, go, { className: 'go' }) : '', stuck ? btn('Start again', () => g.learn(), { className: 'go' }) : '', s.last ? btn('Start page', () => { this.stop(); g.quit(); }) : btn('Skip tutorial', () => this.stop())));
    }
    const aims = s.aims(), spots = aims.filter(a => a?.x !== undefined), now = [this.at, g.tool, g.tray, !!g.quote && !g.drawing, innerWidth].join();
    if (spots.length && now !== this.framed && !g.drawing) { this.framed = now; this.frame(spots); }
    this.ring(aims);
  }
  // Slides (and if needed zooms) the map so nothing covers the places to press
  frame(spots) {
    const v = this.game.view, phone = this.game.ui.phone, low = document.getElementById('bottom').getBoundingClientRect().top, box = phone ? [40, this.card.getBoundingClientRect().bottom + 34, innerWidth - 125, low - 34] : [350, 110, innerWidth - 220, low - 50];
    const xs = spots.map(p => p.x), ys = spots.map(p => p.y), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), a = v.toScreen(x0, y0), b = v.toScreen(x1, y1);
    if (a[0] >= box[0] && a[1] >= box[1] && b[0] <= box[2] && b[1] <= box[3]) return;
    v.follow = false; v.z = Math.min(v.z, (box[2] - box[0]) / Math.max(0.1, x1 - x0), Math.max(40, box[3] - box[1]) / Math.max(0.1, y1 - y0)); v.clamp();
    v.cx = (x0 + x1) / 2 - ((box[0] + box[2]) / 2 - v.w / 2) / v.z; v.cy = (y0 + y1) / 2 - ((box[1] + box[3]) / 2 - v.h / 2) / v.z; v.clamp();
  }
  ring(aims) {
    const boxes = aims.map(a => {
      if (typeof a !== 'string') { const [x, y] = this.game.view.toScreen(a.x, a.y); return [x - 24, y - 24, 48, 48, true]; }
      const r = document.querySelector(a)?.getBoundingClientRect(); return r?.width ? [r.x - 4, r.y - 4, r.width + 8, r.height + 8] : null;
    }).filter(Boolean);
    while (this.rings.length < boxes.length) { const e = document.createElement('div'); e.className = 'ring'; document.body.append(e); this.rings.push(e); }
    this.rings.forEach((e, i) => { const b = boxes[i]; e.hidden = !b; if (!b) return; e.classList.toggle('spot', !!b[4]); Object.assign(e.style, { left: b[0] + 'px', top: b[1] + 'px', width: b[2] + 'px', height: b[3] + 'px' }); });
  }
}
