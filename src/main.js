// Page, game loop and player input.
import { CFG, CITIES, EDITION, mapFile, LINE_COLORS, TRACKS } from './config.js';
import { Sim } from './sim.js';
import { Renderer } from './render.js';
import { UI } from './ui.js';
import { nearestOnPath } from './terrain.js';
import { both, setLang, useNames } from './i18n.js';
import { Menu, readSettings } from './menu.js';
import { packSim, summary, unpackSim } from './save.js';
import { store } from './store.js';
import { Sound, soundFor } from './sound.js';
import { LESSON, Tutorial } from './tutorial.js';
import { Tips } from './tips.js';
import { TWISTS } from './deals.js';

const params = new URLSearchParams(location.search);
const maps = new Map();
// Games saved before the maps were enlarged stay on the small ones: their coordinates only fit there.
async function getMap(city, edition = EDITION) { const id = mapFile(CITIES[city] ? city : 'chongqing', edition); if (!maps.has(id)) { const r = await fetch(`maps/${id}.json`); if (!r.ok) throw new Error('The map could not be loaded'); maps.set(id, await r.json()); } return maps.get(id); }
const first = await getMap(params.get('city') || readSettings().city);

// The city behind the start page: a finished network that just keeps running
function showcase(map) {
  const s = new Sim(map, 7), all = { x0: 0, y0: 0, x1: map.width, y1: map.height }; s.projects.list = []; for (let d = 1; d < 70; d++) s.demand.daily(d);
  s.demand.region = () => all; s.demand.daily = () => {}; s.crowding = () => {}; s.net.region = { ...all }; s.money = 1e5; s.events = [];
  const at = Object.fromEntries(s.demand.centres.map(c => [c.name, c])), ids = {}, stop = n => ids[n] ??= s.buildStation(at[n].x, at[n].y, false, 'hub').station?.id;
  for (const [kind, ...names] of map.showcase) {
    const r = s.buildLine(names.map(stop).filter(Boolean), null, { kind: Object.keys(TRACKS).find(k => TRACKS[k].trains.includes(kind)) }); if (r.ok) for (let i = 0; i < 6; i++) s.buyTrain(r.line.id, kind);
  }
  return s;
}

class Game {
  constructor() {
    this.settings = readSettings(); setLang(this.settings.lang); this.home = true; this.writing = Promise.resolve(); this.map = first; useNames(first); this.sim = showcase(first);
    this.cv = document.getElementById('map'); this.view = new Renderer(this.cv, this.sim); this.ui = new UI(this);
    this.speed = 0; this.last = 1; this.layer = 'city'; this.newRun(); this.reset(); this.listen(); this.menu = new Menu(this); this.sound = new Sound(this.settings.sound); this.tutorial = new Tutorial(this); this.tips = new Tips(this);
    let then = performance.now(), debt = 0;
    const frame = now => {
      debt += Math.min(0.1, (now - then) / 1000) * this.speed; then = now;
      while (debt >= CFG.step) { this.sim.step(); debt -= CFG.step; }
      if (this.home) this.sim.events.length = 0; else { this.news(); this.ui.update(); } this.tutorial.update(); this.tips.update(); this.view.draw(this); requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
  reset() { if (this.ui) this.ui.serviceLine = null; this.track = 'metro'; this.redraw = false; this.kind = 'standard'; this.size = 'small'; this.tray = null; this.pull = null; this.tool = 'pan'; this.active = null; this.selected = null; this.quote = null; this.path = null; this.drawing = false; this.ghost = null; this.rubber = null; this.hover = null; this.flows = null; this.ended = false; }
  // Run logs: a short list in this browser, the full log on the game computer (or by download).
  newRun() { const d = new Date(), p = v => String(v).padStart(2, '0'); this.started = d.toISOString(); this.savedTo = null; this.runId = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${this.sim.seed}`; }
  pastRuns() { try { return JSON.parse(localStorage.getItem('metro-dev-runs')) || []; } catch { return []; } }
  runLog() { return { id: this.runId, started: this.started, saved: new Date().toISOString(), browser: navigator.userAgent, screen: `${innerWidth}x${innerHeight}`, ...this.sim.log() }; }
  save(leaving = false) {
    if (!this.sim.actions.length || this.tutorial.on) return; const log = this.runLog(), id = this.runId, body = JSON.stringify(log);
    localStorage.setItem('metro-dev-runs', JSON.stringify([{ id, city: this.map.id, started: log.started, day: log.day, delivered: log.delivered, residents: log.residents, end: log.over && `${log.over.place}: ${log.over.why.filter(w => w.over).map(w => w.why).join('; ')}` }, ...this.pastRuns().filter(r => r.id !== id)].slice(0, 30)));
    if (store.local) return;      // no game computer to send the full log to
    if (leaving) navigator.sendBeacon('runs', body);
    else fetch('runs', { method: 'POST', body }).then(r => r.ok ? r.json() : null).then(r => { if (r && id === this.runId) this.savedTo = r.file; }).catch(() => {});      // playing without the log server is fine
  }
  download() { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(this.runLog())], { type: 'application/json' })); a.download = this.runId + '.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
  // ---- start page, new games and saves ----
  enter(sim) { this.tutorial.stop(); this.home = false; document.body.classList.remove('home'); this.menu.hide(); this.sim = sim; this.dayKept = sim.day; this.view.setSim(sim); this.reset(); this.view.reset(); this.layer = 'city'; this.ui.toggleStats(false); this.ui.translate(); }
  goHome() { this.tutorial.stop(); this.home = true; document.body.classList.add('home'); this.sim = showcase(this.map); this.view.setSim(this.sim); this.reset(); this.view.reset(); this.ui.tip(''); this.ui.toggleStats(false); this.speed = 1; this.menu.show(); }
  useMap(map) { this.map = map; useNames(map); }
  fresh(twists = []) { const seed = this.seeded ? 0 : +params.get('seed'); this.seeded = true; this.enter(new Sim(this.map, seed || Math.floor(Math.random() * 1e9), this.settings.pace === 'steady' ? 'steady' : 'busy', twists)); this.newRun(); }      // ?seed= applies to the first game
  async newGame(city, twists = []) { this.useMap(await getMap(city || this.map.id)); this.change('city', this.map.id); this.fresh(twists); if (twists.length) this.ui.say(`Twists: ${twists.map(k => TWISTS[k].name).join(', ')}`); this.setSpeed(0); if (this.settings.tips) this.ui.intro(() => this.setSpeed(1)); else this.setSpeed(1); }
  async learn() { const map = await getMap(LESSON.city); await this.leave(); this.useMap(map); this.enter(new Sim(map, LESSON.seed, this.settings.pace === 'steady' ? 'steady' : 'busy')); this.newRun(); this.setSpeed(0); this.tutorial.start(); }
  async restart() { if (!this.sim.over) this.leave(); this.useMap(await getMap(this.map.id)); this.fresh(this.sim.twists); this.setSpeed(1); }
  leave() { if (this.home || this.sim.over || this.tutorial.on) return; this.save(); return this.saveGame(true); }      // keep the game before something replaces it
  async quit() { const kept = this.leave(); this.setSpeed(0); await kept; this.goHome(); }
  pause() { if (this.home || this.menu.open) return; this.wasOn = this.speed; this.setSpeed(0); this.menu.show(); }
  resume() { this.menu.hide(); if (this.wasOn) this.setSpeed(this.wasOn); }
  change(key, v) { this.settings[key] = v; localStorage.setItem('metro-dev-settings', JSON.stringify(this.settings)); if (key === 'sound') { this.sound.level = v; this.sound.wake(); } if (key === 'lang') { setLang(v); this.ui.translate(); } }
  listSaves() { return this.writing.then(() => store.list()); }
  deleteSave(id) { return this.writing = this.writing.then(() => store.remove(id)).catch(() => {}); }
  // One autosave per game, replaced each day; saving by hand always makes a new one. Resolves to true once stored.
  saveGame(auto = false) {
    const about = { id: `${this.runId}-${auto ? 'auto' : 't' + this.sim.tick}`, auto, run: this.runId, started: this.started, saved: new Date().toISOString(), ...summary(this.sim) };
    const state = packSim(this.sim), done = this.writing.then(() => store.put(about, state)).then(() => true, () => false);
    this.writing = done; return done;
  }
  async loadGame(id) {
    const { about, state } = await store.open(id), map = await getMap(about.city, about.map || 1), sim = unpackSim(state, map); await this.leave(); this.useMap(map);      // opened first, so a bad save leaves the current game alone
    this.enter(sim); if (about.auto) { this.newRun(); this.runId = about.run; this.started = about.started; } else this.newRun(); this.setSpeed(0); this.ui.say('Loaded. Press Space to play.');
  }
  get notSaved() { return store.local ? 'The game could not be saved: this browser is out of space or does not allow it' : 'The game could not be saved: the game server did not answer'; }
  keep() {                       // daily autosave
    if (this.sim.over || this.tutorial.on || this.sim.day === this.dayKept) return; this.dayKept = this.sim.day;
    this.saveGame(true).then(ok => { if (!ok && !this.warned) this.ui.say(this.notSaved, true); this.warned = !ok; });
  }
  get draftColor() { return this.quote?.track || this.tool === 'track' ? '#4a5a64' : this.active != null ? this.sim.net.lines.get(this.active)?.color : this.nextColor; }
  get nextColor() { return this.sim.net.nextColor; }
  setSpeed(v) { if (v) this.last = v; this.speed = v; }
  act(r) { this.sound.play(r.ok ? soundFor(this.sim.actions.at(-1)?.[1]) : 'error'); if (!r.ok) this.ui.say(r.msg, true); return r.ok; }
  look(p) { this.view.follow = false; this.view.cx = p.x; this.view.cy = p.y; }
  zoomBy(f) { this.view.follow = false; this.view.zoom(innerWidth / 2, innerHeight / 2, f); }
  openTray(t) { const keep = this.active; this.setTool(t === 'station' || t === 'track' ? t : 'pan'); this.tray = t; if (t === 'track') { this.active = null; this.selected = null; } if (t === 'station') this.active = null; else if (t === 'train' && keep != null) this.tool = 'line'; }
  pickStation(k) { this.size = k; this.setTool('station'); this.tray = 'station'; this.active = null; }
  pickTrack(k) { this.track = k; if (this.quote) this.requote({ kind: k }); }
  requote(o = {}) { const q = this.quote, net = this.sim.net; this.opt = { ...q.opt, ...o }; this.quote = q.track ? net.quoteTrack(q.asked, this.track) : net.quote(q.asked, q.lineId, this.opt); }
  startRedraw() { this.cancel(); this.tray = null; this.redraw = true; this.tool = 'line'; this.ui.say('Drag the new route from one end to the other. Existing track is free'); }
  setTool(t) { this.redraw = false; this.tray = null; this.cancel(); this.tool = t; this.ghost = null; this.ui.tip(''); }
  newLine() { this.setTool('line'); this.active = null; this.selected = null; }
  pickLine(id) { this.redraw = false; const same = this.active === id; this.cancel(); this.selected = null; this.active = same ? null : id; this.tool = this.active == null ? 'pan' : 'line'; }
  show(type, id) { this.redraw = false; this.tray = null; this.cancel(); this.active = null; this.tool = 'pan'; this.selected = { type, id }; }
  select(s) { this.redraw = false; if (s) this.tray = null; this.selected = s; if (!s) { this.active = null; if (this.tool === 'line') this.tool = 'pan'; } }
  cancel() { this.pull = null; this.quote = null; this.path = null; this.drawing = false; this.rubber = null; }
  confirm() { if (!this.quote || this.quote.problem) return; const q = this.quote; if (q.track) { if (this.act(this.sim.buildTrack(q.asked, q.kind))) { this.cancel(); this.ui.say(q.double ? 'Second pair of tracks built. Twice as many trains fit here now' : 'Track built. Draw a line over it, or add more track'); } return; } const r = q.reroute ? this.sim.rerouteLine(q.lineId, q.reroute, q.sid) : this.sim.buildLine(q.asked, q.lineId, q.opt); if (this.act(r)) { this.redraw = false; this.cancel(); this.active = r.line.id; this.tool = 'line'; if (!r.line.trains.length) { this.tray = 'train'; this.kind = TRACKS[r.line.kind].trains[0]; this.ui.say('Now drag a train onto the line, or click one'); } } }
  news() {
    this.keep();
    for (const e of this.sim.events.splice(0)) {
      if (e.type === 'crowd') this.sound.play('crowd'); else if (e.type === 'week') this.sound.play('week'); else if (['project', 'town', 'district'].includes(e.type)) this.sound.play('news');
      if (e.type === 'crowd' && this.settings.alarm && this.speed) this.setSpeed(0);
      if (e.type === 'week') { this.save(); this.ui.say(`New week: grant +${e.data.grant}. Last week's fares: ${e.data.fares.toFixed(1)}${e.data.land >= 0.1 ? `, land value: ${e.data.land.toFixed(1)}` : ''}${e.data.rent >= 0.1 ? `. Mall rent: ${e.data.rent.toFixed(1)}` : ''}${e.data.fees ? `. Feeder buses: -${e.data.fees}` : ''}`); }
      if (e.type === 'project') { const { p, what } = e.data; this.ui.say({ planned: `Announced: ${p.name.toLowerCase()} at ${both({ name: p.place, zh: p.zh })}`, open: `${p.name} at ${p.place} is open.${p.paid ? ` The city paid you ${p.paid} for serving it on time` : p.lasts ? '' : ' No station was serving it, so no bonus'}`, over: `The ${p.name.toLowerCase()} at ${p.place} has ended` }[what], false, p); }
      if (e.type === 'deal' && !this.tutorial.on) { this.sound.play('news'); if (this.speed && !this.quote && !this.drawing && !this.pull && !this.menu.open) this.ui.deals(); }
      if (e.type === 'tight') this.ui.say(`Some cars of ${e.data.name} stay empty: a station it stops at has short platforms`);
      if (e.type === 'town') this.ui.say(`New town planned: ${both(e.data.c)}. It opens in ${CFG.newTown.notice} days${e.data.rich ? '. The city has a budget surplus, so it plans new towns faster' : ''}`, false, e.data.c);
      if (e.type === 'district') this.ui.say(`${both(e.data)} is starting to grow`, false, e.data);
    }
    if (this.sim.over && !this.ended) { this.ended = true; this.tutorial.stop(); this.sound.play('over'); this.save(); this.deleteSave(this.runId + '-auto'); this.ui.toggleStats(false); this.look(this.sim.over.o); const key = 'metro-dev-best' + (this.map.id === 'chongqing' ? '' : '-' + this.map.id), best = Math.max(this.sim.delivered, +localStorage.getItem(key) || 0); localStorage.setItem(key, best); this.ui.gameOver(best, () => this.restart()); }
  }
  stationAt(px, py, r = 20) { let best = null; for (const s of this.sim.net.stations.values()) { const [x, y] = this.view.toScreen(s.x, s.y), d = Math.hypot(x - px, y - py); if (d < r) { r = d; best = s; } } return best; }
  lineAt(px, py) { return this.trackAt(px, py)?.id ?? null; }
  trackAt(px, py, r = 14) {               // { id: line, key: piece of track } under the pointer
    const [x, y] = this.view.toMap(px, py); let best = r / this.view.z, hit = null;
    for (const p of this.view.paths || []) { const d = nearestOnPath(p.pts, x, y).d; if ((d < best || (hit && p.id === this.active && d < best + 1e-6)) && this.sim.net.lines.has(p.id) && this.sim.net.segments.get(p.key) === p.seg && p.seg.lines.has(p.id)) { best = d; hit = { key: p.key, seg: p.seg, id: this.sim.net.lines.get(p.id).root }; } }
    return hit;
  }
  trackPiece(px, py) {            // the piece of track under the pointer, used or not
    const [x, y] = this.view.toMap(px, py); let best = 14 / this.view.z, hit = null; for (const [key, g] of this.sim.net.segments) { const d = nearestOnPath(g.path, x, y).d; if (d < best) { best = d; hit = key; } } return hit;
  }
  addTrain(id, kind) { return this.act(this.sim.stored(kind).length ? this.sim.deployTrain(id, kind) : this.sim.buyTrain(id, kind)); }      // stored trains are used before buying
  dragTrain(e, kind) {
    this.kind = kind;
    const x0 = e.clientX, y0 = e.clientY; let moved = false;
    const over = ev => { const chip = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('[data-line]'); return chip ? +chip.dataset.line : this.lineAt(ev.clientX, ev.clientY); };
    const move = ev => { moved ||= Math.hypot(ev.clientX - x0, ev.clientY - y0) > 6; if (moved) this.ui.tip(over(ev) == null ? `Drop on a line with ${TRACKS[Object.keys(TRACKS).find(k => TRACKS[k].trains.includes(kind))].name} track` : `Add to ${this.sim.net.lines.get(over(ev)).name}`, ev.clientX, ev.clientY); };
    const stop = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', stop); this.ui.tip(''); };
    const up = ev => { stop(); if (moved) { const id = over(ev); if (id != null) this.addTrain(id, kind); } };
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', stop);
  }
  listen() {
    const cv = this.cv; let down = null;
    const extend = (x, y, r = 24) => {
      const s = this.stationAt(x, y, r), last = this.path[this.path.length - 1];
      if (s && s.id !== last) { if (s.id === this.path[this.path.length - 2]) this.path.pop(); else this.path.push(s.id); this.opt = this.redraw ? { redraw: true } : { prefer: this.track }; this.quote = this.tool === 'track' ? this.sim.net.quoteTrack(this.path, this.track) : this.sim.net.quote(this.path, this.active, this.opt); }
      const e = this.sim.net.stations.get(this.path[this.path.length - 1]); this.rubber = [[e.x, e.y], this.view.toMap(x, y)];
    };
    const reroute = (x, y) => {                       // pulling a piece of line towards a station
      const { seg, id, key } = this.pull, net = this.sim.net, A = net.stations.get(seg.a), B = net.stations.get(seg.b), s = this.stationAt(x, y, 26);
      this.active = id; this.quote = s && s.id !== seg.a && s.id !== seg.b ? net.quoteReroute(id, key, s.id) : null;
      this.rubber = this.quote ? null : [[A.x, A.y], this.view.toMap(x, y), [B.x, B.y]];
    };
    // Fingers: one drags, draws or taps; two move and zoom the map together, whatever tool is in hand.
    const fingers = new Map(); let pinch = null;
    const middle = () => { const [a, b] = [...fingers.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.max(24, Math.hypot(a.x - b.x, a.y - b.y)) }; };
    const lift = () => { if (!this.drawing && !this.pull) return; this.drawing = false; this.pull = null; this.rubber = null; if (!this.quote) this.cancel(); };      // what was drawn so far stays as a draft
    const forget = () => { this.ghost = null; this.ui.tip(''); };
    cv.addEventListener('pointerdown', e => {
      const touch = e.pointerType === 'touch', x = e.clientX, y = e.clientY; cv.setPointerCapture(e.pointerId); document.activeElement?.blur?.();
      if (touch) { fingers.set(e.pointerId, { x, y }); if (fingers.size > 1) { lift(); forget(); down = null; pinch = middle(); return; } }
      const s = this.stationAt(x, y, touch ? 32 : 20);
      down = { x, y, cx: this.view.cx, cy: this.view.cy, moved: false, station: s, touch };
      if (!s && this.tool !== 'station' && this.tool !== 'track' && !this.redraw && e.button === 0) { const t = this.trackAt(x, y, touch ? 22 : 14); if (t && (!touch || t.id === this.active)) down.track = t; }      // a finger only bends the selected line, so it can pan over the others
      if (s && (this.tool === 'line' || this.tool === 'track') && e.button === 0) down.draw = s.id;
    });
    cv.addEventListener('pointermove', e => {
      const x = e.clientX, y = e.clientY, touch = e.pointerType === 'touch';
      if (touch) {
        if (!fingers.has(e.pointerId)) return; fingers.set(e.pointerId, { x, y });
        if (pinch) { if (fingers.size < 2) return; const now = middle(), v = this.view; v.follow = false; v.cx -= (now.x - pinch.x) / v.z; v.cy -= (now.y - pinch.y) / v.z; v.zoom(now.x, now.y, now.d / pinch.d); pinch = now; return; }
      }
      const s = this.stationAt(x, y); this.hover = s?.id ?? null;
      if (down && !down.moved && Math.hypot(x - down.x, y - down.y) > (touch ? 9 : 5)) {
        down.moved = true; if (touch) { down.x = x; down.y = y; forget(); }
        if (down.draw != null) { const on = touch && this.quote && this.path?.[this.path.length - 1] === down.draw; if (!on) { this.cancel(); this.path = [down.draw]; } this.drawing = true; }      // a finger can carry on from the end of a draft
      }
      if (this.drawing) extend(x, y, touch ? 32 : 24);
      else if (down?.track && down.moved) { if (!this.pull) { this.cancel(); this.selected = null; this.pull = down.track; this.drawing = false; this.tool = 'line'; } reroute(x, y); }
      else if (down?.moved) { this.view.follow = false; this.view.cx = down.cx - (x - down.x) / this.view.z; this.view.cy = down.cy - (y - down.y) / this.view.z; this.view.clamp(); }
      if (this.tool === 'station' && !down?.moved && !touch) this.preview(x, y);
      cv.style.cursor = this.tool === 'station' ? 'crosshair' : s ? 'pointer' : down?.moved ? 'grabbing' : 'default';
    });
    cv.addEventListener('pointerup', e => {
      if (fingers.delete(e.pointerId) && pinch) {      // the finger that stays keeps moving the map, and never counts as a tap
        if (fingers.size > 1) pinch = middle(); else { pinch = null; const f = [...fingers.values()][0]; down = f ? { ...f, cx: this.view.cx, cy: this.view.cy, moved: true, touch: true } : null; } return;
      }
      const d = down; down = null; if (!d) return;
      if (this.pull) { this.pull = null; this.rubber = null; if (!this.quote) this.ui.say('Drag the line onto a station to reroute it'); return; }
      if (this.drawing) { this.drawing = false; this.rubber = null; if (this.path.length < 2) this.cancel(); return; }
      if (d.moved) return;
      if (d.touch && d.draw != null && (this.tool === 'track' || this.active == null || this.redraw)) {      // tapping station after station also draws
        if (!this.path) { this.cancel(); this.path = [d.draw]; this.ui.say('Now tap the next station'); } else { extend(d.station ? this.view.toScreen(d.station.x, d.station.y)[0] : d.x, d.station ? this.view.toScreen(d.station.x, d.station.y)[1] : d.y, 32); this.rubber = null; } return;
      }
      if (d.draw != null) this.cancel(); this.click(e, d.station);
    });
    cv.addEventListener('pointercancel', e => { fingers.delete(e.pointerId); if (fingers.size < 2) pinch = null; down = null; lift(); });
    cv.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch') forget(); });
    for (const k of ['gesturestart', 'gesturechange']) document.addEventListener(k, e => e.preventDefault(), { passive: false });      // Safari would zoom the whole page
    cv.addEventListener('wheel', e => { e.preventDefault(); this.view.follow = false; this.view.zoom(e.clientX, e.clientY, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0012))); }, { passive: false });
    cv.addEventListener('contextmenu', e => { e.preventDefault(); this.setTool('pan'); this.select(null); });
    addEventListener('resize', () => this.view.resize()); addEventListener('pagehide', () => { if (!this.home && !this.sim.over) this.save(true); }); document.addEventListener('visibilitychange', () => { if (document.hidden && this.sim.tick) this.leave(); });
    addEventListener('keydown', e => {
      if (!document.getElementById('modal').hidden || e.target.tagName === 'INPUT') return;
      const k = e.key.toLowerCase(); if (this.menu.open) { if (k === 'escape') { e.preventDefault(); this.menu.back(); } return; }
      if (k === 'escape' && this.ui.serviceLine != null) { e.preventDefault(); this.ui.openServices(null); return; }
      if (k === 'tab' || (k === 'escape' && !document.getElementById('stats').hidden)) { e.preventDefault(); this.ui.toggleStats(); return; }
      if (k === ' ') { e.preventDefault(); document.activeElement?.blur(); this.setSpeed(this.speed ? 0 : this.last); }
      else if ('123'.includes(k)) this.setSpeed([1, 2, 4][k - 1]);
      else if (k === 's') this.openTray(this.tray === 'station' ? null : 'station'); else if (k === 'l') this.newLine(); else if (k === 'b') this.openTray(this.tray === 'track' ? null : 'track');
      else if (k === 't') { if (this.active != null) { const l = this.sim.net.lines.get(this.active); this.addTrain(this.active, TRACKS[l.kind].trains.includes(this.kind) ? this.kind : TRACKS[l.kind].trains[0]); } else this.openTray(this.tray === 'train' ? null : 'train'); }
      else if (k === 'f') this.view.fit();
      else if (k === 'enter') { if (this.quote) { e.preventDefault(); this.confirm(); } }
      else if (k === 'escape') { if (this.tray || this.quote || this.selected || this.active != null || this.tool !== 'pan') { this.setTool('pan'); this.select(null); } else this.pause(); }
    });
  }
  preview(px, py, touch = false) {
    let [x, y] = this.view.toMap(px, py); const on = this.sim.net.trackNear(x, y); if (on) { x = on.x; y = on.y; }
    const why = this.sim.net.stationProblem(x, y); this.ghost = { x, y };
    if (why) return this.ui.tip(why, px, py);
    const near = this.sim.tiles.filter(t => Math.hypot(t.x - x, t.y - y) <= CFG.station.walk && !this.sim.terrain.blocked(x, y, t.x, t.y)), sum = k => near.reduce((m, t) => m + t[k], 0);
    this.ghost.serves = near;
    this.ui.tip(`${both({ name: this.sim.net.localName(x, y)[0], zh: this.sim.net.localName(x, y)[1] })}: ${this.sim.net.stationCost(x, y, this.size)}\nServes ${sum('homes')} homes, ${sum('jobs')} jobs${sum('campus') ? `, ${sum('campus')} campus` : ''}${on ? on.lines.size ? `\nJoins ${[...this.sim.net.roots(on.lines)].map(i => this.sim.net.lines.get(i).name).join(' and ')}${touch ? '' : '\nShift: pass without stopping'}` : '\nOn existing track' : ''}${touch ? '\nTap again to build' : ''}`, px, py);
  }
  click(e, station) {
    if (e.button) return;
    const [x, y] = this.view.toMap(e.clientX, e.clientY);
    if (this.tool === 'station' && e.pointerType === 'touch') {      // a finger hides what is under it: first look, then tap again to build
      const g = this.ghost, at = g && this.view.toScreen(g.x, g.y);
      if (!at || Math.hypot(at[0] - e.clientX, at[1] - e.clientY) > 34) { this.preview(e.clientX, e.clientY, true); return; }
      const r = this.sim.buildStation(g.x, g.y, true, this.size); this.act(r); this.ghost = null; this.ui.tip(''); return;
    }
    if (this.tool === 'station') { const r = this.sim.buildStation(x, y, true, this.size, e.shiftKey); this.act(r); if (r.ok) this.preview(e.clientX, e.clientY); return; }
    if (station) { this.active = null; this.tool = 'pan'; this.selected = { type: 'station', id: station.id }; return; }
    const piece = this.trackPiece(e.clientX, e.clientY); if (piece && (this.tool === 'track' || !this.sim.net.segments.get(piece).lines.size)) { const keep = this.tool === 'track'; this.cancel(); this.active = null; this.selected = { type: 'track', key: piece }; if (!keep) this.tool = 'pan'; return; }
    if (this.tool === 'track') { this.selected = null; return; }
    const id = this.lineAt(e.clientX, e.clientY); if (id != null) { this.cancel(); this.selected = null; this.active = id; this.tool = 'line'; return; }
    const t = this.sim.tiles.reduce((a, b) => Math.hypot(a.x - x, a.y - y) < Math.hypot(b.x - x, b.y - y) ? a : b);
    this.active = null; if (this.tool === 'line') this.tool = 'pan';
    this.selected = Math.hypot(t.x - x, t.y - y) < 0.7 && t.homes + t.jobs + t.campus ? { type: 'tile', id: t.id } : null;
  }
}
const game = new Game();
if (params.has('test')) window.game = game;            // hook for automated browser checks
if (params.has('skip')) { game.fresh(); game.setSpeed(0); } else game.goHome();
