// The running game: clock, residents' trips, trains, crowding, income and player actions. No drawing here.
import { closeBook, noteLeft, noteRun } from './why.js';
import { CFG, paced, SERVICES, TRACKS, STATIONS, TRAINS } from './config.js';
import { makeRng } from './rng.js';
import { Terrain } from './terrain.js';
import { Network, segKey, slotsOf, trackFor } from './network.js';
import { Demand } from './demand.js';
import { Projects } from './projects.js';
import { planCity } from './plan.js';
import { DEALS, DEAL_DAYS, TWISTS, offer } from './deals.js';

// Player actions. Each successful one is recorded, so a run can be replayed from its log.
const ACTIONS = ['buildStation', 'removeStation', 'buildLine', 'rerouteLine', 'setStop', 'upgradeStation', 'upgradeTo', 'setDeck', 'toggleDeck', 'autoDecks', 'feeder', 'shortenLine', 'trimLine', 'setShare', 'removeLine', 'buyTrain', 'addCar', 'sellTrain', 'moveTrain', 'storeTrain', 'deployTrain', 'sellStored', 'raiseLimit', 'buildTrack', 'removeTrack', 'clearTracks', 'upgradeTrack', 'convertTrack', 'setKind', 'addTurn', 'addService', 'setService', 'setWeight', 'removeService', 'setTrain', 'lengthenStation', 'lengthenPlatforms', 'takeDeal', 'buildMall', 'closeMall'];
const no = msg => ({ ok: false, msg }), yes = (extra = {}) => ({ ok: true, ...extra });

export class Sim {
  constructor(map, seed = 1, pace = 'steady', twists = []) {
    this.twists = twists.filter(k => TWISTS[k]); this.boons = [];
    this.map = map; this.seed = seed; this.start = pace; this.rng = makeRng(seed);
    this.terrain = new Terrain(map); this.net = new Network(this.terrain);
    this.time = 0; this.day = 0; this.money = CFG.money.start + this.twists.reduce((m, k) => m + (TWISTS[k].money || 0), 0); this.delivered = 0; this.bused = 0;
    this.over = null; this.events = []; this.seen = -1; this.cache = new Map(); this.spent = 0;
    this.week = { fares: 0, delivered: 0, land: 0, led: 0 }; this.led = 0; this.history = []; this.days = []; this.inService = new Set();
    this.net.buildRoutes();
    this.plan = planCity(map, seed, pace); this.demand = new Demand(this); this.demand.start(); this.projects = new Projects(this); this.net.region = this.demand.region(0);
    this.tick = 0; this.depot = []; this.flow = new Map(); this.actions = []; this.warnings = []; this.tally(); this.wire();
  }
  wire() {                       // record every successful player action
    let inside = false;
    for (const name of ACTIONS) { const fn = this[name].bind(this); this[name] = (...args) => { if (inside) return fn(...args); inside = true; try { const r = fn(...args); if (r.ok) this.actions.push([this.tick, name, args, +this.money.toFixed(2)]); return r; } finally { inside = false; } }; }
  }
  get tiles() { return this.demand.tiles; }
  get residents() { return this.demand.residents; }
  get weekIndex() { return Math.floor(this.day / CFG.weekDays); }
  get weekend() { return this.day % CFG.weekDays >= 5; }
  get dayPart() { return this.time / CFG.day - this.day; }
  emit(type, data) { this.events.push({ type, data, time: this.time }); if (this.events.length > 200) this.events.shift(); }
  nextTime(part) { const t = (this.day + part) * CFG.day; return t > this.time ? t : t + CFG.day; }

  // ---- routes between neighbourhoods ----
  refresh() {
    if (this.seen === this.net.version) return;
    this.seen = this.net.version; this.cache.clear(); this.net.assignDecks(); this.net.buildRoutes(); this.fitCars();
    for (const t of this.tiles) {
      t.access = [];
      for (const s of this.net.stations.values()) {
        const d = Math.hypot(s.x - t.x, s.y - t.y);
        if (d <= CFG.station.walk && !this.walkBlocked(s, t)) t.access.push({ s: s.id, walk: d * CFG.walkPace });
        else if (s.buses && d <= CFG.feeder.reach && !this.walkBlocked(s, t)) t.access.push({ s: s.id, walk: CFG.feeder.wait + d * CFG.feeder.pace, feed: true });
      }
    }
    this.inService = new Set([...this.net.lines.values()].filter(l => this.net.running(l)).flatMap(l => l.stops.filter(i => this.net.calls(l, i))));
    this.retry();                // a new route frees people who were stuck
    for (const s of this.net.stations.values()) {
      const q = s.queue; s.queue = [];
      for (const p of q) if (this.net.routes.get(p.goal)?.wait.has(s.id)) s.queue.push(p); else this.lost(p);
    }
  }
  fitCars() {
    for (const R of this.net.lines.values()) {
      if (R.id !== R.root || R.stops.length < 2) continue; const trains = this.net.fleet(R).trains, fits = new Map(); for (const t of trains) { if (!fits.has(t.type)) fits.set(t.type, this.net.fitFor(R, t.type)); t.fit = fits.get(t.type); }
      const tight = trains.some(t => t.fit < t.cars); if (tight && !R.tight) this.emit('tight', R); R.tight = tight;
    }
  }
  growable(l) { return this.net.fleet(l).trains.filter(t => t.cars < Math.min(TRAINS[t.type].maxCars, this.net.fitFor(l, t.type))).sort((a, b) => a.cars - b.cars); }      // trains that can take another car, shortest first
  retry() { const stuck = this.tiles.flatMap(t => [...t.stranded.splice(0), ...t.inbound.splice(0)]); for (const p of stuck) this.depart(p, p.work, true); }
  walkBlocked(s, t) { s.walls ||= new Map(); if (!s.walls.has(t.id)) s.walls.set(t.id, this.terrain.blocked(s.x, s.y, t.x, t.y)); return s.walls.get(t.id); }
  bestRoute(a, b, onFoot = false) {   // onFoot: without feeder buses
    const key = (a.id * 4096 + b.id) * 2 + onFoot; let r = this.cache.get(key);
    if (r !== undefined) return r;
    const all = [];
    for (const to of b.access) {
      if (onFoot && to.feed) continue; const R = this.net.routes.get(to.s); if (!R) continue;
      for (const from of a.access) {
        if (from.s === to.s || (onFoot && from.feed)) continue;
        const w = R.wait.get(from.s); if (w === undefined) continue;
        const time = from.walk + w + to.walk;
        all.push({ from: from.s, to: to.s, access: from.walk, egress: to.walk, time, feedFrom: from.feed, feedTo: to.feed });
      }
    }
    all.sort((a, b) => a.time - b.time); r = all[0] || null; if (r) r.all = all.filter(o => o.time <= r.time + CFG.choice.look).map(o => [o, Math.exp((r.time - o.time) / CFG.choice.spread)]);
    this.cache.set(key, r); return r;
  }
  // One of the sensible options: close calls are shared out, clearly worse ones are rare.
  pickRoute(a, b, onFoot) { const r = this.bestRoute(a, b, onFoot); return r && r.all.length > 1 ? r.all[this.rng.pick(r.all.map(o => o[1]))][0] : r; }
  // Passengers notice full trains and packed platforms, and later ones plan around them.
  lookAround() {
    const C = CFG.choice, waiting = new Map(), want = new Map();
    for (const s of this.net.stations.values()) for (const [next, line, n] of this.queues(s)) waiting.set(`${line.root}|${s.id}>${next}`, n);
    for (const line of this.net.lines.values()) { if (!this.net.running(line)) continue; const n = line.stops.length, gap = this.net.headway(line);
      for (let i = 0; i < n; i++) for (const d of [1, -1]) { const j = this.net.nextIndex(line, i, d); if (j < 0) continue; const k = `${line.root}|${line.stops[i]}>${line.stops[j]}`, f = this.flow.get(k), trips = f ? (f.trips || 0) + (f.trips0 || 0) : 0, room = trips ? Math.max(1, ((f.room || 0) + (f.room0 || 0)) / trips) : Infinity;
        const slow = 1 + C.crush * Math.max(0, this.fullness(line.root, line.stops[i], line.stops[j]) - C.from) / (1 - C.from), queue = gap * Math.min(4, Math.max(0, (waiting.get(k) || 0) / room - 0.7)); want.set(k, { slow, queue: Math.min(queue, want.get(k)?.queue ?? Infinity) }); } }
    const feel = new Map(); for (const [k, w] of want) { const o = this.net.feel.get(k) || { slow: 1, queue: 0 }, e = { slow: o.slow + (w.slow - o.slow) * C.ease, queue: o.queue + (w.queue - o.queue) * C.ease }; if (e.slow > 1.005 || e.queue > 0.05) feel.set(k, e); }
    if (feel.size || this.net.feel.size) { this.net.feel = feel; this.cache.clear(); this.net.buildRoutes(); }
  }

  // ---- residents ----
  // Two places around the same station have no train between them, so people walk: straight there, or past the station if a river or ridge is in the way.
  localWalk(a, b) {
    const shared = a.access.filter(x => b.access.some(y => y.s === x.s)).map(x => this.net.stations.get(x.s)); if (!shared.length) return null;
    const far = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
    return CFG.walkPace * (this.terrain.blocked(a.x, a.y, b.x, b.y) ? Math.min(...shared.map(s => far(a, s) + far(s, b))) : far(a, b));
  }
  depart(p, dest, commute = false) {
    const d = Math.hypot(p.at.x - dest.x, p.at.y - dest.y);
    p.dest = dest; p.goal = null;
    if (p.at === dest) return this.arrive(p);
    if (d < CFG.walkTrip && !this.terrain.blocked(p.at.x, p.at.y, dest.x, dest.y)) { p.state = 'walk'; p.timer = d * CFG.walkPace; return; }
    let r = this.pickRoute(p.at, dest), full = null;
    if (r?.feedFrom || r?.feedTo) {                        // needs a seat on the feeder bus at either end
      const need = [r.feedFrom && r.from, r.feedTo && r.to].filter(Boolean).map(i => this.net.stations.get(i));
      full = need.find(s => s.fed >= this.feederSeats(s)); if (full) { full = full.id === r.from && r.feedFrom ? 'home' : 'work'; r = this.pickRoute(p.at, dest, true); } else for (const s of need) s.fed++;
    }
    if (r) { p.state = 'access'; p.goal = r.to; p.from = r.from; p.egress = r.egress; p.timer = r.access; return; }
    const foot = this.localWalk(p.at, dest); if (foot !== null) { p.state = 'walk'; p.timer = foot; return; }
    if (commute && p.at === p.home) {                      // the end of the trip that lacks service gets the blame
      const away = full ? full === 'work' : this.served(p.home); if (p.visitor && away) return this.bus(p); if (this.day < ((away ? p.work : p.home).coaches || 0)) return this.bus(p);      // a new project still has city coaches
      p.state = 'stranded'; (away ? p.work.inbound : p.home.stranded).push(p); return;
    }
    this.bus(p);
  }
  // ---- deals and twists, see deals.js ----
  tally() { const m = {}; for (const { fx = {} } of [...this.twists.map(k => TWISTS[k]), ...this.boons.map(b => DEALS[b.id])]) for (const k in fx) m[k] = (m[k] ?? 1) * fx[k]; this.net.cuts = m; this.net.version++; }
  rate(k) { return this.net.cut(k); }
  trainCost(type) { return TRAINS[type].cost * this.rate('train'); }
  carCost(type) { return TRAINS[type].car * this.rate('train'); }
  gift(type, n) { for (let i = 0; i < n; i++) this.depot.push({ id: this.net.nextTrain++, type, cars: CFG.train.startCars, pax: [], delay: 0, stored: this.time - CFG.train.moveDelay }); }
  deals(day) {                   // once a day: deals end, and every two weeks there is a new offer
    if (this.boons.some(b => b.until <= day)) { this.boons = this.boons.filter(b => !(b.until <= day)); this.tally(); }
    if (day % DEAL_DAYS) return; this.offer = { day, list: offer(this, day) }; this.offered = this.offer.list.map(o => o.id); this.emit('deal', this.offer);
  }
  takeDeal(i) {
    const o = this.offer?.list[i]; if (!o) return no('This offer has ended'); const D = DEALS[o.id]; this.offer = null; D.give?.(this, o.n);
    if (D.fx) { this.boons.push({ id: o.id, n: o.n, until: D.days ? this.day + D.days : Infinity, uses: D.uses || 0 }); this.tally(); this.refresh(); } return yes({ deal: o });
  }
  opened() { const b = this.boons.find(b => b.uses); if (b && !--b.uses) { this.boons.splice(this.boons.indexOf(b), 1); this.tally(); } }      // a new line has used up a free opening
  get income() { return CFG.paces[this.start]?.income || 1; }      // multiplies grant and fares
  get yield() { const T = CFG.money.thin; return Math.min(1, (T.from / Math.max(1, this.residents.length)) ** T.power); }      // what is left of a fare or land value after running costs
  get grant() { const M = CFG.money, k = (M.gone - this.residents.length) / (M.gone - M.full); return Math.round(Math.max(M.floor, M.grant * Math.min(1, k)) * this.income); }
  landValue(units) { const m = units * paced(this.start, 'pull').land * this.yield * this.rate('land'); this.led += units; this.week.led += units; this.week.land += m; this.money += m; }
  feederSeats(s) { return s.buses * CFG.feeder.seats; }
  served(t) { return t.access.some(a => this.inService.has(a.s)); }
  bus(p) { p.state = 'bus'; p.goal = null; p.timer = Math.hypot(p.at.x - p.dest.x, p.at.y - p.dest.y) * CFG.busPace; this.bused++; }
  lost(p) { p.state = 'bus'; p.goal = null; p.timer = CFG.day * 0.2; }       // the line vanished under them
  // ---- malls ----
  get fare() { return CFG.money.fare * this.income * this.yield * this.rate('fare'); }
  mallSpot(s) { return this.tiles[s.mallAt] || this.tiles.filter(t => t.access.some(a => a.s === s.id && !a.feed)).sort((a, b) => Math.hypot(a.x - s.x, a.y - s.y) - Math.hypot(b.x - s.x, b.y - s.y))[0]; }
  mallCost(s) { return (CFG.mall.cost[s.mall || 0] ?? Infinity) * this.rate('station'); }
  mallNeeds(s) { const k = CFG.mall.needs[s.mall || 0], K = STATIONS[k]; return !k || s.floors >= K.floors && s.platforms >= K.platforms ? null : K; }      // the size it still has to reach
  get outings() { let n = 0; for (const s of this.net.stations.values()) n += s.mall || 0; return Math.min(CFG.mall.most, n * CFG.mall.trips); }
  buildMall(id) {
    const s = this.net.stations.get(id), c = s ? this.mallCost(s) : Infinity; if (c === Infinity) return no('Already the biggest mall'); const K = this.mallNeeds(s); if (K) return no(`Needs a station of size ${K.name}`);
    const t = this.mallSpot(s); if (!t) return no('No neighbourhood within walking distance'); if (!this.pay(c)) return no('Not enough money');
    s.mall = (s.mall || 0) + 1; s.mallAt = t.id; s.mallPaid = (s.mallPaid || 0) + c; s.shop ||= { n: 0, rent: 0, last: null }; t.shops += CFG.mall.shops; return yes();
  }
  closeMall(id) {
    const s = this.net.stations.get(id); if (!s?.mall) return no('No mall here'); this.tiles[s.mallAt].shops -= s.mall * CFG.mall.shops; this.money += s.mallPaid * CFG.refund; s.mall = 0; s.mallPaid = 0; delete s.mallAt; delete s.shop; return yes();
  }
  arrive(p) {
    if (p.shopping && p.goal != null) { const s = this.net.stations.get(p.goal); if (s?.mall && p.dest.id === s.mallAt) { const rent = this.fare * CFG.mall.rent; this.money += rent; this.week.rent = (this.week.rent || 0) + rent; s.shop.n++; s.shop.rent += rent; } }
    p.at = p.dest; p.state = 'idle'; p.goal = null;
    if (p.visitor) { if (p.at === p.home) p.gone = true; else p.next = this.time + CFG.projects.stay * CFG.day; return; }
    if (p.at === p.home) p.next = this.nextTime(p.am);
    else if (p.at === p.work && !p.shopping) p.next = Math.max(this.time, (this.day + p.pm) * CFG.day);
    else p.next = this.time + CFG.day * 0.08;             // finished shopping
  }
  think(p) {                     // an idle resident whose next departure is due
    if (p.visitor) return this.depart(p, p.home);
    if (p.at === p.home) {
      if (!this.weekend && this.twists.some(k => TWISTS[k].drive && this.rng() < TWISTS[k].drive)) { p.next = this.nextTime(p.am); return; }      // goes by car today
      if (!this.weekend) { p.shopping = false; this.depart(p, p.work, true); return; }
      p.next = this.nextTime(p.am);
      if (this.rng() < CFG.demand.weekendTrip + this.outings) { const s = this.demand.chooseShop(p.at); if (s && (this.bestRoute(p.at, s) || Math.hypot(s.x - p.at.x, s.y - p.at.y) < CFG.walkTrip)) { p.shopping = true; this.depart(p, s); } }
      return;
    }
    if (!p.shopping && !this.weekend && this.rng() < (this.projects.festival ? CFG.demand.festival : CFG.demand.eveningShop) + this.outings) { const s = this.demand.chooseShop(p.at); if (s && this.bestRoute(p.at, s)) { p.shopping = true; this.depart(p, s); return; } }
    p.shopping = false; this.depart(p, p.home);
  }
  strandCap(t) { return CFG.tile.stranded + (t.hall || 0); }      // a rail station or airport has a hall to wait in
  moveResidents(dt) {
    for (const list of [this.residents, this.projects.visitors]) for (const p of list) {
      if (p.state === 'idle') { if (p.next <= this.time) this.think(p); }
      else if (p.state === 'access') {
        if ((p.timer -= dt) <= 0) {
          const s = this.net.stations.get(p.from);
          if (s && this.net.routes.get(p.goal)?.wait.has(s.id)) { p.state = 'wait'; p.via = null; s.queue.push(p); } else this.lost(p);
        }
      } else if (p.state === 'walk' || p.state === 'bus' || p.state === 'egress') { if ((p.timer -= dt) <= 0) this.arrive(p); }
    }
    for (const t of this.tiles) if (t.stranded.length) {
      t.bus += (CFG.tile.buses + (t.taxis || 0)) * dt / CFG.day;
      while (t.bus >= 1 && t.stranded.length) { t.bus--; this.bus(t.stranded.shift()); }
    } else t.bus = Math.min(t.bus, 1);
    for (const t of this.tiles) if (t.inbound.length) {
      t.busIn += CFG.tile.inboundBuses * dt / CFG.day;
      while (t.busIn >= 1 && t.inbound.length) { t.busIn--; this.bus(t.inbound.shift()); }
    } else t.busIn = Math.min(t.busIn, 1);
  }

  // ---- trains ----
  placeTrain(line, t, i = 0) { t.at = line.stops[Math.min(i, line.stops.length - 1)]; t.to = null; t.dist = 0; t.timer = CFG.train.dwell; t.left = null; t.idle = 0; t.from = null; }
  // After a line changes shape, keep trains where they are if their track still exists.
  fixTrains(line) {
    const kin = this.net.family(line), ok = (l, t) => { const i = l.stops.indexOf(t.at); return i >= 0 && (t.to == null || l.stops[this.net.nextIndex(l, i, t.dir)] === t.to); }; Object.assign(this.net.lines.get(line.root), { lastOut: {}, leg: 0, legs: {} });
    for (const l of kin) for (const t of [...l.trains]) {
      if (ok(l, t)) continue; const o = kin.find(o => ok(o, t)); if (o) { l.trains.splice(l.trains.indexOf(t), 1); o.trains.push(t); continue; }
      const at = kin.find(o => o.stops.includes(t.at)) || kin.find(o => o.stops.includes(t.to)) || l; l.trains.splice(l.trains.indexOf(t), 1); at.trains.push(t);
      this.placeTrain(at, t, Math.max(0, at.stops.includes(t.at) ? at.stops.indexOf(t.at) : at.stops.indexOf(t.to)));
    }
  }
  // At an end station a train is given its next destination, keeping every branch and service near its share of trains.
  // Counted for each direction on its own, or one end could get all the rapids and the other all the locals.
  dispatch(line, t) {
    const F = this.net.fleet(line); if (F.kin.length < 2) return line; const R = this.net.lines.get(line.root), sent = R.sent ||= {}, n = o => sent[o.id + ':' + t.dir] || 0;
    const mix = [...(F.of || [])].join(); if ((R.sentFor || '') !== mix) { for (const k in sent) delete sent[k]; R.sentFor = mix; }      // other services take turns now: start counting afresh
    const o = F.kin.filter(o => (!F.of || F.of.get(o.id) === F.home(t.type)) && !o.loop === !line.loop && (o.loop || t.dir === 1 ? o.stops[0] : o.stops[o.stops.length - 1]) === t.at).sort((a, b) => (n(a) + 1) / F.share.get(a.id) - (n(b) + 1) / F.share.get(b.id))[0]; if (!o) return line;
    sent[o.id + ':' + t.dir] = n(o) + 1; if (o !== line) { line.trains.splice(line.trains.indexOf(t), 1); o.trains.push(t); } return o;
  }
  unload(line, t) {
    const turned = !line.loop && this.net.nextIndex(line, line.stops.indexOf(t.at), t.dir) < 0;
    if (turned) { t.dir = -t.dir; t.timer += CFG.train.turn; } const free = turned || line.loop && t.at === line.stops[0]; if (free) line = this.dispatch(line, t);      // on a loop, services take turns where the ring starts
    const from = line, to = free && this.wanted(line, t); if (to) { line.trains.splice(line.trains.indexOf(t), 1); to.trains.push(t); t.delay = this.net.tripTime(from, this.net.lineSpeed(from)) / (from.loop ? 4 : 2); this.net.version++; }      // runs there empty
    const i = line.stops.indexOf(t.at), s = this.net.stations.get(t.at), stay = [], was = t.pax.length;
    for (const p of t.pax) {
      if (p.goal === t.at) { p.state = 'egress'; p.timer = p.egress; s.served++; s.off++; this.delivered++; this.week.delivered++; const fare = this.fare; this.money += fare; this.week.fares += fare; continue; }
      const R = this.net.routes.get(p.goal), on = (to ? undefined : R?.ride.get(line.id)?.[t.dir][i]) ?? Infinity, off = R?.after.get(`${t.at}|${line.root}`) ?? Infinity;
      if (on === Infinity && off === Infinity) this.lost(p);
      else if (off < on) { p.state = 'wait'; p.via = line.root; p.since = this.time; s.queue.push(p); s.changed = (s.changed || 0) + 1; }
      else stay.push(p);
    }
    t.pax = stay; t.timer += this.boarding(s, was - stay.length, line.root, t); return line;
  }
  // A service that shares no end station with this one and is short of trains, while this one has too many.
  // Also moves a train off a service that is meant for another kind of train.
  wanted(line, t) {
    const F = this.net.fleet(line), pool = F.home?.(t.type), groups = F.of ? F.groups.filter(g => g.pool === pool) : F.groups, right = !F.of || F.of.get(line.id) === pool; if (right && groups.length < 2) return null; const has = g => g.kin.reduce((m, o) => m + o.trains.length, 0), mine = groups.find(g => g.kin.includes(line)); if (right && (!mine || has(mine) <= mine.n)) return null;
    const g = groups.find(g => has(g) < g.n) || (right ? null : groups[0]); return g ? g.kin.reduce((a, b) => b.trains.length < a.trains.length ? b : a) : null;
  }
  capOf(t) { return Math.min(t.cars, t.fit || t.cars) * TRAINS[t.type].cap; }      // fit: cars that fit the platforms, see Network.fitFor
  boarding(s, n, lineId, t) { return n * CFG.train.perPassenger / (TRAINS[t?.type]?.doors || 1) / this.net.boardSpeed(s, lineId); }
  load(line, t) {
    const i = line.stops.indexOf(t.at), s = this.net.stations.get(t.at), cap = this.capOf(t), was = t.pax.length;
    if (t.delay > 0 || !s.queue.length || !this.net.calls(line, t.at)) return 0;
    const rest = [];
    for (const p of s.queue) {
      const R = this.net.routes.get(p.goal);
      const ride = R?.ride.get(line.id)?.[t.dir][i] ?? Infinity, walk = p.via == null ? 0 : this.net.change(s, p.via, line.root), late = p.via == null ? undefined : R?.after.get(`${s.id}|${p.via}`);
      const there = !walk || this.time >= p.since + walk - 1e-9;      // people changing trains first have to walk to this platform
      const wants = there && ride < Infinity && (late === undefined ? ride <= (R.wait.get(s.id) ?? Infinity) : ride + walk + CFG.transfer <= late + 1e-9);
      if (wants && t.pax.length < cap) { p.state = 'ride'; p.board = s.id; p.hop = p.via; p.left = false; p.via = null; t.pax.push(p); } else { if (wants && !p.left) { p.left = true; noteLeft(this, line, s); } rest.push(p); }
    }
    s.queue = rest; const n = t.pax.length - was; s.on += n; line.rode += n; return n;
  }
  count(line, t) {               // records how full a train is on the stretch it is entering
    const k = `${line.root}|${t.at}>${t.to}`, f = this.flow.get(k) || { n: 0, full: 0, n0: 0, full0: 0 }; f.n += t.pax.length; f.full += t.pax.length ** 2 / this.capOf(t); f.trips = (f.trips || 0) + 1; f.room = (f.room || 0) + (t.room ?? this.capOf(t)); this.flow.set(k, f); noteRun(this, line, t, this.capOf(t));
  }
  // Direction for a train that starts from the first station: on a loop, the one with fewer trains.
  wayRound(line, t) { return line.loop && this.net.ringTrains(line).filter(o => o !== t && o.delay <= 0).reduce((m, o) => m + o.dir, 0) > 0 ? -1 : 1; }
  // Overtaking. Along a single pair of tracks nobody passes the train ahead, whatever its line. That takes a station with a spare
  // platform (Network.canPass), or a stretch with two pairs. Trains that turn back at a station stand clear of the others there.
  // `moving`: trains by stretch and direction, `standing`: by station.
  traffic() {
    const moving = new Map(), standing = new Map(), add = (m, k, v) => m.has(k) ? m.get(k).push(v) : m.set(k, [v]);
    for (const line of this.net.lines.values()) for (const t of line.trains) if (t.delay <= 0) t.to != null ? add(moving, `${t.at}>${t.to}${line.kind}`, t) : add(standing, t.at, { t, root: line.root });
    return { moving, standing, enter: (line, t) => { t.went = this.entries = (this.entries || 0) + 1; add(moving, `${t.at}>${t.to}${line.kind}`, t); }, stop: (line, t) => add(standing, t.at, { t, root: line.root }) };
  }
  limit(T, line, t) {            // how far along its stretch this train can get now
    if (this.net.segment(t.at, t.to, line.kind).pairs > 1) return Infinity; let far = Infinity;
    for (const o of T.moving.get(`${t.at}>${t.to}${line.kind}`) || []) if (o !== t && o.at === t.at && o.to === t.to && (o.dist > t.dist || o.dist === t.dist && (o.went || 0) < (t.went || 0))) far = Math.min(far, o.dist - CFG.train.behind); return far;
  }
  inTheWay(T, line, t, sid, from, before = Infinity) {      // a train standing in this station that came the same way, arrived earlier and can't be passed
    if (from == null || !T.standing.has(sid) || this.net.segment(from, sid, line.kind)?.pairs > 1 || this.net.canPass(sid, line)) return false; const s = this.net.stations.get(sid), mine = s.deck[line.root] || [0];
    return T.standing.get(sid).some(({ t: o, root }) => o !== t && o.at === sid && o.to == null && o.from === from && !o.turns && o.came < before && (root === line.root || (s.deck[root] || [0]).some(i => mine.includes(i))));
  }
  held(line, sid, s) { const R = this.net.lines.get(line.root), w = R.wait ||= {}; w[sid] = (w[sid] || 0) + s; }      // time lost behind slower trains, by the station where passing would help
  moveTrains(dt) {
    const T = this.traffic();
    for (const line of this.net.lines.values()) {
      if (line.stops.length < 2) continue;
      const speed = this.net.lineSpeed(line), F = this.net.fleet(line), P = this.net.pool(line), tag = P.key ? '#' + P.key : F.of ? '#' : '', R = this.net.lines.get(line.root);
      for (const t of [...line.trains]) {
        if (t.tick === this.tick) continue; t.tick = this.tick;          // already moved with the service it came from
        if (t.delay > 0) { if ((t.delay -= dt) <= 0) { t.delay = 0; this.placeTrain(line, t, 0); t.dir = this.wayRound(line, t); this.net.version++; } continue; }
        if (t.to != null) {
          const step = speed * dt, was = t.dist; t.dist = Math.max(was, Math.min(was + step, this.limit(T, line, t))); if (t.dist < was + step - 1e-9) this.held(line, t.to, dt * (1 - (t.dist - was) / step)); let stuck = false;
          for (let len; t.to != null && !this.net.calls(line, t.to) && t.dist >= (len = this.net.segment(t.at, t.to, line.kind).price.length);) {      // running through without stopping
            if (this.inTheWay(T, line, t, t.to, t.at)) { t.dist = len; stuck = true; this.held(line, t.to, dt); break; }
            t.at = t.to; t.dist -= len; t.to = line.stops[this.net.nextIndex(line, line.stops.indexOf(t.at), t.dir)]; const rest = t.dist; t.dist = 0; T.enter(line, t); t.dist = Math.max(0, Math.min(rest, this.limit(T, line, t))); t.room = this.capOf(t) - t.pax.length; this.count(line, t);
          }
          if (!stuck && t.dist >= this.net.segment(t.at, t.to, line.kind).price.length) { t.from = t.at; t.came = this.time; t.at = t.to; t.to = null; t.dist = 0; t.timer = CFG.train.dwell; const now = this.unload(line, t); t.room = this.capOf(t) - t.pax.length; t.timer += this.boarding(this.net.stations.get(t.at), this.load(now, t), now.root, t); t.turns = now.stops[0] === t.at || !now.loop && now.stops.at(-1) === t.at; T.stop(now, t); }
          continue;
        }
        if ((t.timer -= dt) > 0) continue;
        // Even out spacing: fully at the ends of the line, however many arrive together, and a little at every stop on the way.
        const i = line.stops.indexOf(t.at), end = line.loop ? i === 0 : i === 0 || i === line.stops.length - 1, skip = o => o.own && Object.keys(o.skips).length > 0, solo = !end && skip(line), own = end && !P.kin.some(o => !o.own && (o.stops[0] === t.at || !o.loop && o.stops[o.stops.length - 1] === t.at) && !o.loop === !line.loop), k = t.at + ':' + t.dir + (solo ? ':' + line.id : own ? ':turn' : '') + tag;      // on the way, a rapid keeps its distance only from its own kind, so it can overtake locals; where only extra services turn back, they keep it from each other, not from trains passing by
        const out = R.lastOut ||= {}, ends = o => o.stops[0] === t.at || !o.loop && o.stops[o.stops.length - 1] === t.at, goes = o => { const n = o.stops.indexOf(t.at); return n >= 0 && this.net.nextIndex(o, n, t.dir) >= 0; }, ring = line.loop || P.kin.some(o => o.loop) ? this.net.ringTrains(line).filter(o => o.delay <= 0) : [], way = o => o.loop && ring.length ? 2 * ring.filter(x => x.dir === t.dir).length / ring.length : 1,
          legs = tag ? R.legs ||= {} : R, leg = tag || 'leg', here = P.kin.reduce((m, o) => m + ((solo ? o === line : own ? !o.loop === !line.loop && ends(o) && goes(o) : (!skip(o) || ends(o)) && goes(o)) ? F.rate.get(o.id) * way(o) : 0), 0), round = Math.min(P.cycle * 1.8, Math.max(P.cycle, (legs[leg] || 0) * 2)), gap = here ? round / P.cycle / here : 0;      // from real running times, which include boarding
        if (P.running > 1 && this.time - (out[k] ?? -1e9) < gap * (end ? CFG.train.keepEnd : CFG.train.keep)) { t.idle = (t.idle || 0) + dt; continue; }
        const j = this.net.nextIndex(line, i, t.dir);
        if (j < 0) { t.dir = -t.dir; continue; }
        if (!end && t.from != null && this.inTheWay(T, line, t, t.at, t.from, t.came)) { this.held(line, t.at, dt); continue; }
        this.load(line, t);
        out[k] = this.time; if (end) { if (t.left != null) { const took = this.time - t.left - (t.idle || 0); legs[leg] = legs[leg] ? legs[leg] + (took - legs[leg]) * 0.15 : took; } t.left = this.time; t.idle = 0; }
        t.to = line.stops[j]; t.dist = 0; T.enter(line, t);
        this.count(line, t);
        line.load += (t.pax.length / this.capOf(t) - line.load) * 0.12;
      }
    }
  }

  // ---- crowding and losing ----
  crowding(dt) {
    const check = (o, over, kind, pace = 1) => {
      o.crowd = over ? o.crowd + dt * pace * this.rate('rush') : Math.max(0, o.crowd - dt * CFG.crowd.recover);
      if (over && !o.warned) { o.warned = true; this.emit('crowd', { kind, o }); const w = this.troubles().find(x => x.o === o); this.warnings.push([+(this.time / CFG.day).toFixed(2), o.name, w?.kind, w ? w.n + '/' + w.cap : '', w?.why]); }
      if (!o.crowd) o.warned = false;
      if (o.crowd >= CFG.crowd.limit && !this.over) { this.over = { kind, o, time: this.time, why: this.troubles().filter(x => x.o === o) }; this.emit('over', this.over); }
    };
    for (const s of this.net.stations.values()) s.peak = Math.max(s.peak || 0, s.queue.length / this.net.capacity(s.id));
    for (const s of this.net.stations.values()) { const cap = this.net.capacity(s.id); check(s, s.queue.length > cap, 'station', this.pace(s.queue.length / cap)); }
    for (const t of this.tiles) if (t.crowd || t.stranded.length || t.inbound.length) check(t, this.day >= CFG.crowd.graceDays && (t.stranded.length > this.strandCap(t) || t.inbound.length > CFG.tile.inbound), 'neighbourhood');
  }

  // How full trains are between two stops, as the average passenger there sees it, over today and yesterday.
  fullness(root, a, b) { const f = this.flow.get(`${root}|${a}>${b}`), n = f ? f.n + f.n0 : 0; return n < 8 ? 0 : (f.full + f.full0) / n; }
  busiest(line) {                // the fullest stretch of a line: { v, a, b }
    let best = { v: 0 }; for (const l of this.net.family(line)) { const n = l.stops.length; for (let i = 0; i < (l.loop ? n : n - 1); i++) { const a = l.stops[i], b = l.stops[(i + 1) % n]; for (const [x, y] of [[a, b], [b, a]]) { const v = this.fullness(l.root, x, y); if (v > best.v) best = { v, a: x, b: y }; } } } return best;
  }
  remedy(line) {                 // the next thing that lets a line carry more
    const F = this.net.fleet(line), max = this.net.maxTrains(line);
    return F.used + 1 <= max ? `Add trains (${F.used} of ${max})` : this.growable(line).length ? 'Lengthen its trains' : F.trains.length && this.net.longerPlan(line) ? 'Lengthen its platforms, then its trains' : this.net.raisePlan(line) ? 'Raise its train limit' : 'It is at its limit: build another route';
  }
  jam(s) { const [q] = this.queues(s).sort((a, b) => b[2] - a[2]); return q && { next: q[3], line: q[1], n: q[2] }; }      // which line and direction most people here are waiting for
  queues(s) {                    // people waiting, by [next stop, line]
    if (!s.queue.length) return [];
    const by = new Map(), at = []; for (const l of this.net.lines.values()) { const i = l.stops.indexOf(s.id); if (i >= 0 && this.net.running(l) && this.net.calls(l, s.id)) for (const d of [1, -1]) { const j = this.net.nextIndex(l, i, d); if (j >= 0) at.push([l, d, i, l.stops[j]]); } }
    for (const p of s.queue) { const R = this.net.routes.get(p.goal); if (!R) continue; let best = null, t = Infinity; for (const o of at) { const v = R.ride.get(o[0].id)?.[o[1]][o[2]] ?? Infinity; if (v < t) { t = v; best = o; } } if (best) { const k = best[0].root + '>' + best[3], e = by.get(k) || { line: this.net.lines.get(best[0].root), next: best[3], to: best[0].stops[this.net.nextCall(best[0], best[2], best[1])], n: 0 }; e.n++; by.set(k, e); } }
    return [...by.values()].map(e => [e.next, e.line, e.n, e.to]);
  }
  crowdWhy(s) {
    if (!this.inService.has(s.id)) return 'No trains are running here'; const j = this.jam(s); if (!j) return 'More passengers than the trains can carry';
    return `${j.n} wait for ${j.line.name} towards ${this.net.stations.get(j.next).name}. ${this.remedy(j.line)}`;
  }
  raiseLimit(id) {               // upgrades whatever track holds this line back
    const l = this.net.lines.get(id); if (!l) return no('Choose a line'); const R = this.net.lines.get(l.root), p = this.net.raisePlan(R); if (!p) return no('The train limit is already fully raised');
    if (!this.pay(p.cost)) return no('Not enough money'); for (const [k, v] of p.levels) Object.assign(this.net.segments.get(k), v); this.net.version++; this.refresh(); return yes({ max: p.max });
  }
  buildTrack(ids, kind = 'metro') {
    const q = this.net.quoteTrack(ids, kind); if (q.problem) return no(q.problem); if (!this.pay(q.total)) return no('Not enough money');
    if (q.double) { for (const k of q.double) this.widen(this.net.segments.get(k)); this.net.version++; this.refresh(); } else this.net.applyQuote(q); return yes({ quote: q });
  }
  removeTrack(key) {
    const g = this.net.segments.get(key); if (!g) return no('No such track'); if (g.lines.size) return no('Lines still use this track'); this.money += this.net.trackRefund(key); this.net.segments.delete(key); this.net.version++; this.refresh(); return yes();
  }
  clearTracks() { const list = this.net.unused; if (!list.length) return no('No unused track'); for (const k of list) { this.money += this.net.trackRefund(k); this.net.segments.delete(k); } this.net.version++; this.refresh(); return yes(); }
  widen(g) { g.pairs = (g.pairs || 1) + 1; }
  upgradeTrack(key, what) {
    const g = this.net.segments.get(key); if (!g) return no('No such track'); what ||= this.net.nextUpgrade(g); const c = this.net.upgradeCost(g, what); if (c === Infinity) return no('This track is fully upgraded'); if (!this.pay(c)) return no('Not enough money'); if (what === 'pair') this.widen(g); else g.level = (g.level || 0) + 1; this.net.version++; this.refresh(); return yes();
  }
  convertTrack(key, kind) {      // unused track only; a line moves all its track at once, see setKind
    const g = this.net.segments.get(key); if (!g || !TRACKS[kind] || g.kind === kind) return no('No such track'); if (g.lines.size) return no('Lines still use this track'); const to = segKey(g.a, g.b, kind); if (this.net.segments.has(to)) return no('This track is already there');
    if (!this.pay(this.net.convertCost(g, kind))) return no('Not enough money'); this.net.segments.delete(key); g.kind = kind; this.net.segments.set(to, g); this.net.version++; this.refresh(); return yes({ key: to });
  }
  setKind(id, kind) {            // trains that don't fit the new track go to the depot
    const l = this.net.lines.get(id), R = l && this.net.lines.get(l.root); if (!R || !TRACKS[kind] || R.kind === kind) return no('Choose a line'); if (!this.pay(this.net.kindPlan(R, kind).cost)) return no('Not enough money');
    for (const t of [...this.net.fleet(R).trains]) if (!TRACKS[kind].trains.includes(t.type)) this.toDepot(R, t); for (const o of this.net.family(R)) if (o.train && !TRACKS[kind].trains.includes(o.train)) delete o.train; this.net.applyKind(R, kind); this.fixTrains(R); this.refresh(); return yes();
  }
  lengthenStation(id) {           // platforms for one more car
    const s = this.net.stations.get(id), c = s ? this.net.longerCost(id, this.net.carsAt(id) + 1) : Infinity; if (c === Infinity) return no('Already fully upgraded'); if (!this.pay(c)) return no('Not enough money');
    s.cars = this.net.carsAt(id) + 1; s.paid += c; this.net.version++; this.refresh(); return yes();
  }
  lengthenPlatforms(id) {         // all stations that keep a line's trains short, see Network.longerPlan
    const l = this.net.lines.get(id), p = l && this.net.longerPlan(l); if (!p) return no('Already fully upgraded'); if (!this.pay(p.cost)) return no('Not enough money');
    for (const i of p.short) { const s = this.net.stations.get(i); s.paid += this.net.longerCost(i, p.cars); s.cars = p.cars; } this.net.version++; this.refresh(); return yes();
  }
  toDepot(line, t) { const o = this.net.family(line).find(o => o.trains.includes(t)); o.trains.splice(o.trains.indexOf(t), 1); for (const p of t.pax) this.lost(p); t.pax = []; t.stored = this.time; this.depot.push(t); this.net.version++; }
  pace(r) { const P = CFG.crowd.pace, u = Math.max(0, Math.min(2, (r - 1) * 2)); return u < 1 ? P[0] + (P[1] - P[0]) * u : P[1] + (P[2] - P[1]) * (u - 1); }      // r: waiting / room
  // Everything close to its limit, worst first, with a plain reason. Used by the alerts, panels and end screen.
  troubles() {
    const out = [], put = (kind, o, n, cap, why) => { if (n > cap * 0.6) out.push({ kind, o, n, cap, over: n > cap, crowd: o.crowd, left: Math.max(0, CFG.crowd.limit - o.crowd) / this.rate('rush') / (kind === 'station' ? this.pace(n / cap) : 1), why }); };
    for (const s of this.net.stations.values()) if (s.queue.length) put('station', s, s.queue.length, this.net.capacity(s.id), s.queue.length > this.net.capacity(s.id) * 0.6 ? this.crowdWhy(s) : '');
    for (const t of this.tiles) {
      if (t.stranded.length) put('homes', t, t.stranded.length, this.strandCap(t), this.gap(t));
      if (t.inbound.length) put('jobs', t, t.inbound.length, CFG.tile.inbound, this.served(t) && !this.feedFull(t) ? "Its line doesn't connect to the lines its workers use" : this.gap(t));
    }
    return out.sort((a, b) => b.crowd - a.crowd || b.n / b.cap - a.n / a.cap);
  }
  feedFull(t) { const a = t.access.filter(a => this.inService.has(a.s)); return a.length && a.every(x => x.feed) ? a.map(x => this.net.stations.get(x.s)).find(s => s.fed >= this.feederSeats(s)) : null; }
  gap(t) {                       // why a neighbourhood has no service
    const f = this.feedFull(t); if (f) return `The feeder bus from ${f.name} is full: add a bus`; if (this.served(t)) return 'The metro from here does not reach their work';
    if (t.access.length) return 'Its station has no running trains';
    let best = null, d = CFG.station.walk * 1.7; for (const s of this.net.stations.values()) { const v = Math.hypot(s.x - t.x, s.y - t.y); if (v < d) { d = v; best = s; } }
    if (!best) return 'No station nearby';
    return d <= CFG.station.walk ? `A river or ridge blocks the walk to ${best.name}` : `${best.name} is ${d.toFixed(1)} km away, walking limit ${CFG.station.walk} km${!best.buses && d <= CFG.feeder.reach && !this.walkBlocked(best, t) ? '. A feeder bus would reach it' : ''}`;
  }

  step() {
    if (this.over) return;
    const dt = CFG.step;
    this.refresh();
    this.time += dt; this.tick++;
    if (this.tick % 10 === 0) { const to = this.demand.region(this.time / CFG.day), r = this.net.region, k = 1 - Math.exp(-dt * 10 / (CFG.region.ease * CFG.day)); for (const e in r) r[e] += (to[e] - r[e]) * k;
      for (const p of this.projects.shown) { const c = CFG.region.clear, T = this.terrain; r.x0 = Math.min(r.x0, Math.max(0, p.x - c)); r.y0 = Math.min(r.y0, Math.max(0, p.y - c)); r.x1 = Math.max(r.x1, Math.min(T.w, p.x + c)); r.y1 = Math.max(r.y1, Math.min(T.h, p.y + c)); } }     // the map widens gradually
    const day = Math.floor(this.time / CFG.day + 1e-9);
    if (day > this.day) {
      this.day = day;
      this.demand.daily(day); this.projects.daily(day);
      let feeders = false; for (const s of this.net.stations.values()) { s.peak = s.queue.length / this.net.capacity(s.id); s.fedLast = s.fed; s.fed = 0; if (s.shop) s.shop = { n: 0, rent: 0, last: { n: s.shop.n, rent: s.shop.rent } }; feeders ||= s.buses > 0; } if (feeders) this.retry();
      for (const [k, f] of this.flow) if (f.n || f.n0) { f.n0 = f.n; f.full0 = f.full; f.trips0 = f.trips; f.room0 = f.room; f.n = f.full = f.trips = f.room = 0; } else this.flow.delete(k);
      let rides = 0; closeBook(this);
      for (const l of this.net.lines.values()) { rides += l.rode; l.rodeLog = [...l.rodeLog, l.rode].slice(-7); l.rode = 0; if (l.id === l.root) { l.waited = l.wait || {}; l.wait = {}; } }
      for (const s of this.net.stations.values()) { s.onLog = [...s.onLog, s.on].slice(-7); s.offLog = [...s.offLog, s.off].slice(-7); s.on = s.off = 0; }
      this.days.push({ residents: this.residents.length, rides, money: +this.money.toFixed(1), delivered: this.delivered, waiting: [...this.net.stations.values()].reduce((m, s) => m + s.queue.length, 0), stuck: this.tiles.reduce((m, t) => m + t.stranded.length + t.inbound.length, 0) });
      if (day % CFG.weekDays === 0) {
        const grant = this.grant; this.money += grant; this.demand.reconsider(); const fees = this.feederFees(); this.money = Math.max(0, this.money - fees);
        this.history.push({ ...this.week, grant, residents: this.residents.length, money: this.money });
        this.emit('week', { ...this.week, grant, fees }); this.week = { fares: 0, delivered: 0, land: 0, led: 0 };
      }
      this.deals(day);
    }
    if (this.tick % Math.round(CFG.choice.every * CFG.day / dt) === 0) this.lookAround();
    this.projects.step(); this.moveResidents(dt); this.moveTrains(dt); this.crowding(dt);
  }
  run(seconds) { for (let n = Math.round(seconds / CFG.step); n > 0 && !this.over; n--) this.step(); }

  // ---- run log ----
  log() {
    const o = this.over, r = v => +v.toFixed(2);
    return { depot: this.depot.map(t => `${t.type} x${t.cars}`), format: 1, seed: this.seed, tick: this.tick, day: r(this.time / CFG.day), week: this.weekIndex + 1, delivered: this.delivered, residents: this.residents.length, money: r(this.money), spent: r(this.spent), bused: this.bused, led: r(this.led),
      over: o && { place: o.o.name, zh: o.o.zh, x: r(o.o.x), y: r(o.o.y), why: o.why.map(w => ({ kind: w.kind, n: w.n, cap: w.cap, over: w.over, why: w.why })) },
      stations: [...this.net.stations.values()].map(s => ({ id: s.id, name: s.name, x: r(s.x), y: r(s.y), decks: s.decks, floors: s.deck, buses: s.buses, mall: s.mall || 0, waiting: s.queue.length, capacity: this.net.capacity(s.id), crowd: r(s.crowd), lines: this.net.linesAt(s.id).map(l => l.id) })),
      lines: [...this.net.lines.values()].map(l => ({ id: l.id, root: l.root, name: l.name, service: l.own ? l.label : null, stops: l.stops, passes: l.stops.filter(i => !this.net.calls(l, i)), loop: l.loop, trains: l.trains.map(t => t.type + ' ' + t.cars), load: r(l.load), busiest: r(this.busiest(l).v), kind: l.kind, maxTrains: this.net.maxTrains(l), headway: Number.isFinite(this.net.headway(l)) ? r(this.net.headway(l)) : null })),
      tracks: [...this.net.segments].map(([k, g]) => ({ key: k, level: g.level || 0, pairs: g.pairs || 1, km: r(g.price.length), lines: [...this.net.roots(g.lines)], use: r(this.net.trackUse(g) / this.net.trackLimit(g)) })),
      districts: this.demand.centres.filter(c => c.open && c.since > 0).map(c => [c.name, c.since]),
      projects: this.projects.shown.map(p => ({ district: p.district, type: p.type, place: p.place, told: p.tell, open: p.open, size: p.size, stage: p.stage, bonus: p.paid })),
      city: this.map.id, map: this.map.edition || 1, pace: this.start, twists: this.twists, deals: this.boons.map(b => b.id), warnings: this.warnings, days: this.days, weeks: this.history, actions: this.actions, config: CFG, trains: TRAINS };
  }

  // ---- player actions ----
  pay(cost) { if (cost > this.money + 1e-6) return false; this.money -= cost; this.spent += cost; return true; }
  buildStation(x, y, join = true, kind = 'small', pass = false) {      // pass: lines already on this track run through without stopping
    const on = join ? this.net.trackNear(x, y) : null; if (on) { x = on.x; y = on.y; }
    const why = this.net.stationProblem(x, y); if (why) return no(why);
    if (!this.pay(this.net.stationCost(x, y, kind))) return no('Not enough money');
    const station = this.net.addStation(x, y, kind);
    if (on) {
      for (const [key] of on.all) this.net.split(key, station, on.along);
      for (const id of on.lines) {
        const line = this.net.lines.get(id), R = this.net.lines.get(line.root); Object.assign(R, { lastOut: {}, leg: 0, legs: {} }); if (pass) { (R.skips ||= {})[station.id] = true; if (line.own) line.skips[station.id] = true; }
        for (const t of line.trains) if ((t.at === on.seg.a && t.to === on.seg.b) || (t.at === on.seg.b && t.to === on.seg.a)) {
          const first = this.net.segment(t.at, station.id, line.kind).price.length;
          if (t.dist < first) t.to = station.id; else { t.at = station.id; t.dist -= first; }
        }
      }
    }
    this.refresh(); return yes({ station, joined: on ? [...on.lines] : [] });
  }
  removeStation(id) {
    if (this.net.through(id).length) return no('Remove its lines first');
    const s = this.net.stations.get(id); if (s.mall) this.closeMall(id); this.money += s.paid * CFG.refund; for (const k of this.net.unused) { const g = this.net.segments.get(k); if (g.a === id || g.b === id) { this.money += this.net.trackRefund(k); this.net.segments.delete(k); } }
    for (const p of s.queue) this.lost(p);
    this.net.removeStation(id); this.refresh(); return yes();
  }
  buildLine(ids, lineId = null, opt = {}) {      // opt: { branch, flip }, see Network.quote
    const q = this.net.quote(ids, lineId, opt); if (q.problem) return no(q.problem);
    if (!this.pay(q.total)) return no('Not enough money');
    const line = this.net.applyQuote(q); this.fixTrains(line); if (lineId == null) this.opened(); this.refresh(); return yes({ line, quote: q });
  }
  setStop(id, sid, on) {         // whether a line's main service stops at a station it runs through
    const l = this.net.lines.get(id), R = l && this.net.lines.get(l.root); if (!R || !this.net.base(R).some(o => o.stops.includes(sid))) return no('This line does not go there');
    if (!on && this.net.isEnd(R, sid)) return no('Trains always stop at the end of a line');
    if (on) delete R.skips?.[sid]; else (R.skips ||= {})[sid] = true; Object.assign(R, { lastOut: {}, leg: 0, legs: {} }); this.net.version++; this.refresh(); return yes();
  }
  rerouteLine(lineId, key, sid) {
    const q = this.net.quoteReroute(lineId, key, sid); if (q.problem) return no(q.problem);
    if (!this.pay(q.total)) return no('Not enough money');
    const line = this.net.applyReroute(q); this.fixTrains(line); this.refresh(); return yes({ line, quote: q });
  }
  upgradeStation(id, what, deck = 0) {
    const s = this.net.stations.get(id), C = CFG.station, list = what === 'floor' ? C.floor.cost[s.floors] : s.decks[deck] < C.platforms.max ? C.platforms.cost[s.platforms] : undefined, cost = list * this.rate('station');
    if (list === undefined) return no('Already fully upgraded'); if (!this.pay(cost)) return no('Not enough money');
    s.paid += cost; if (what !== 'floor') { s.decks[deck]++; return yes(); }
    s.decks.push(1); const to = s.decks.length - 1;       // the newest line on the busiest shared floor moves down
    const over = i => this.net.onDeck(s, i) - s.decks[i], busy = s.decks.map((_, i) => i).filter(i => i !== to && this.net.onDeck(s, i) > 1).sort((a, b) => over(b) - over(a))[0];
    if (busy !== undefined) { const d = s.deck[Object.keys(s.deck).filter(k => s.deck[k].includes(busy)).pop()]; d[d.indexOf(busy)] = to; }
    this.net.spreadDecks(s); return this.replan();
  }
  upgradeTo(id, kind) {          // buys whatever the station lacks for this size, all or nothing
    const s = this.net.stations.get(id), K = STATIONS[kind], cost = this.net.gradeCost(s, kind); if (!cost) return no('Already that size'); if (cost > this.money + 1e-6) return no('Not enough money');
    while (s.floors < K.floors) this.upgradeStation(id, 'floor');
    while (s.platforms < K.platforms) { const need = i => this.net.onDeck(s, i) - s.decks[i], i = s.decks.map((_, i) => i).filter(i => s.decks[i] < CFG.station.platforms.max).sort((a, b) => need(b) - need(a))[0]; this.upgradeStation(id, 'platforms', i); }     // on the busiest floor
    return yes();
  }
  setDeck(id, lineId, deck) { const s = this.net.stations.get(id); if (!s?.decks[deck] || !s.deck[lineId]) return no('No such floor'); s.deck[lineId] = [deck]; s.manual = true; return this.replan(); }      // this floor only
  toggleDeck(id, lineId, deck) {   // a line may use several floors, but at least one
    const s = this.net.stations.get(id), d = s?.deck[lineId]; if (!s?.decks[deck] || !d) return no('No such floor');
    if (!d.includes(deck)) d.push(deck); else if (d.length > 1) d.splice(d.indexOf(deck), 1); else return no('A line needs at least one floor');
    s.manual = true; return this.replan();
  }
  autoDecks(id) { const s = this.net.stations.get(id); if (!s) return no('No such station'); s.manual = false; s.deck = {}; return this.replan(); }
  replan() { this.net.version++; this.refresh(); return yes(); }      // floors decide how long changing trains takes
  feederFees() { return [...this.net.stations.values()].reduce((m, s) => m + s.buses * CFG.feeder.weekly, 0) * this.rate('busfee'); }
  feeder(id, add) {                // add: 1 buys a bus, -1 gives one up (no refund, but the weekly fee stops)
    const s = this.net.stations.get(id), F = CFG.feeder; if (add > 0 && s.buses >= F.max) return no(`No more than ${F.max} buses per station`); if (add < 0 && !s.buses) return no('No feeder buses here');
    if (add > 0 && !this.pay(F.cost * this.rate('bus'))) return no('Not enough money'); s.buses += add; this.net.version++; this.refresh(); return yes();
  }
  shortenLine(id, end) {
    const l = this.net.lines.get(id); if (this.net.base(l).length > 1) return no('Choose which end to cut');
    if (l.stops.length <= 2 && !l.loop) return this.removeLine(id);
    this.net.shorten(id, end); this.fixTrains(l); this.refresh(); return yes();
  }
  trimLine(id, end, whole = false) {      // cuts one stop, or a whole branch, off one end station
    const l = this.net.lines.get(id); if (!this.net.ends(l).some(e => e.id === end)) { const o = this.endsAt(l, end); return o ? this.removeService(o.id) : no('Not an end of this line'); }
    const { T, gone } = this.net.trimPlan(l, end, whole); if (T.edges.length <= gone.length) return this.removeLine(id);
    this.net.trim(l, end, whole); this.fixTrains(this.net.lines.get(l.root)); this.refresh(); return yes();
  }
  // ---- extra services: short runs, rapids and so on, see Network.place ----
  extra(id) { const o = this.net.lines.get(id); return o?.own ? o : null; }
  endsAt(l, sid) { return this.net.extras(l).find(o => o.stops[0] === sid || o.stops.at(-1) === sid); }
  replanned(l) { const R = this.net.lines.get(l.root); this.fixTrains(R); this.refresh(); }
  addService(id, type, stops, weight = 1) {
    const l = this.net.lines.get(id), R = l && this.net.lines.get(l.root); if (!R || !SERVICES[type]) return no('Choose a line');
    if (this.net.extras(R).length >= CFG.maxExtras) return no(`No more than ${CFG.maxExtras} extra services on a line`); if (![1, 2, 3, 4, 5, 6, 7, 8, 9].includes(weight)) return no('Choose a number from 1 to 9');
    const o = this.net.addExtra(R, type, stops, weight); if (!o) return no('A service needs at least two stops'); this.replanned(R); return yes({ service: o });
  }
  setService(id, stops, must = null) {      // the stations it stops at; it runs from the first to the last. must: one it has to reach, even if that means another branch
    const o = this.extra(id); if (!o) return no('No such service'); if (!this.net.place(o, stops, must)) return no('A service needs at least two stops'); this.replanned(o); return yes();
  }
  setWeight(id, weight) {          // how often this service runs compared with the line's others
    const o = this.net.lines.get(id); if (!o || !(o.own || o.id === o.root)) return no('No such service'); if (![1, 2, 3, 4, 5, 6, 7, 8, 9].includes(weight)) return no('Choose a number from 1 to 9');
    if (o.own) o.weight = weight; else o.main = weight; this.net.lines.get(o.root).sent = {}; this.net.version++; this.refresh(); return yes();
  }
  removeService(id) { const o = this.extra(id); if (!o) return no('No such service'); this.net.dropExtra(o); this.replanned(o); return yes(); }
  setTrain(id, type) {             // the kind of train a service runs with, or null for any
    const o = this.net.lines.get(id), R = o && this.net.lines.get(o.root); if (!o || !(o.own || o === R)) return no('No such service'); if (type && !TRACKS[R.kind].trains.includes(type)) return no('Those trains need other track');
    if (type) o.train = type; else delete o.train; R.lastOut = {}; this.net.version++; this.refresh(); return yes();
  }
  // Stations to start a new service with. Rapids: the ends, and the busiest and best connected stations between them.
  // Short runs: the fuller end of the line. Follows the branch with the most trains.
  suggest(id, type) {
    if (this.net.lines.get(id).loop) return this.suggestRing(this.net.lines.get(id), type);
    const net = this.net, l = net.lines.get(id), F = net.fleet(l), path = net.base(l).reduce((a, b) => F.share.get(b.id) > F.share.get(a.id) ? b : a).stops, n = path.length; if (n < 3) return null;
    if (type === 'short') { const k = Math.max(2, Math.ceil(n * 0.6)), load = path.slice(1).map((b, i) => this.fullness(l.root, path[i], b) + this.fullness(l.root, b, path[i])), sum = list => list.reduce((m, v) => m + v, 0); return sum(load.slice(1 - k)) > sum(load.slice(0, k - 1)) ? path.slice(-k) : path.slice(0, k); }
    const mid = path.slice(1, -1), keep = new Set([path[0], path[n - 1], ...mid.sort((a, b) => this.worth(b) - this.worth(a)).slice(0, Math.min(n - 3, Math.round((n - 2) * SERVICES[type].keep)))]); return path.filter(i => keep.has(i));
  }
  // On a loop. Rapids: its busiest and best connected stations. Short runs: the fullest stretch.
  suggestRing(l, type) {
    const p = l.stops, n = p.length; if (n < 4) return null; const next = i => p[(i + 1) % n], load = p.map((a, i) => this.fullness(l.root, a, next(i)) + this.fullness(l.root, next(i), a));
    if (type === 'short') { const k = Math.max(3, Math.ceil(n * 0.5)), sum = i => load.reduce((m, _, j) => m + (j < k - 1 ? load[(i + j) % n] : 0), 0), from = p.reduce((b, _, i) => sum(i) > sum(b) + 1e-9 ? i : b, 0); return Array.from({ length: k }, (_, j) => p[(from + j) % n]); }
    const keep = new Set([...p].sort((a, b) => this.worth(b) - this.worth(a)).slice(0, Math.max(3, Math.round(n * SERVICES[type].keep)))); return p.filter(i => keep.has(i));
  }
  worth(i) { const s = this.net.stations.get(i), log = [...s.onLog, ...s.offLog], n = this.net.linesAt(i).length; return (log.length ? log.reduce((m, v) => m + v, 0) / log.length : 0) * (1 + 0.5 * (n - 1)) + n * 0.01; }
  addTurn(id, sid, side) {       // only in logs from before extra services: a short run from every end on one side
    const l = this.net.lines.get(id), R = l && this.net.lines.get(l.root); if (!R || R.loop) return no('Choose a line'); const T = this.net.tree(R); if (!T.into.has(sid) || !T.out.has(sid)) return no('Choose a stop in the middle of the line');
    if (this.endsAt(R, sid)) return no('Some trains already turn back there'); const parts = new Map(); for (const { stops } of this.net.base(R)) { const i = stops.indexOf(sid), p = i < 0 ? [] : side ? stops.slice(i) : stops.slice(0, i + 1); if (p.length) parts.set(p.join(), p.filter(v => v === sid || this.net.calls(R, v))); }
    for (const p of parts.values()) { const r = this.addService(R.id, 'short', p); if (!r.ok) return r; } return yes();
  }
  setShare(id, end, weight) {      // 1 to 3: how often trains go to this end compared with the others
    const R = this.net.lines.get(this.net.lines.get(id).root); if (![1, 2, 3].includes(weight)) return no('Not an end of this line'); if (!this.net.ends(R).some(e => e.id === end)) { const o = this.endsAt(R, end); return o ? this.setWeight(o.id, weight) : no('Not an end of this line'); }
    (R.weights ||= {})[end] = weight; R.sent = {}; this.net.version++; this.refresh(); return yes();
  }
  removeLine(id) {
    const l = this.net.lines.get(id); 
    for (const t of this.net.fleet(l).trains) { for (const p of t.pax) this.lost(p); t.pax = []; t.stored = this.time; this.depot.push(t); }
    this.net.removeLine(id); this.refresh(); return yes();
  }
  misfit(l, type) { const need = trackFor(type); return TRACKS[l.kind].trains.includes(type) ? null : `${TRAINS[type].name} trains need ${TRACKS[need].name} track. ${l.name} runs on ${TRACKS[l.kind].name} track`; }
  buyTrain(id, type = null) {      // default: the basic train for this line's track
    let l = this.net.lines.get(id); if (!l) return no('Choose a line'); type ||= TRACKS[l.kind].trains[0]; const F = this.net.fleet(l), bad = this.misfit(l, type); if (bad) return no(bad);
    if (!this.net.fits(l, type)) return no(this.noRoom(F, type, this.net.maxTrains(l)));
    if (!this.pay(this.trainCost(type))) return no('Not enough money');
    return this.addTrain(F, { id: this.net.nextTrain++, type, cars: CFG.train.startCars, pax: [], delay: 0 });
  }
  noRoom(F, type, max) { return F.used + 1 <= max ? `Not enough room for a ${TRAINS[type].name} train: it takes ${slotsOf(type)} slots` : 'This line is full of trains: lengthen them or build another line'; }
  addTrain(F, t) {
    const plan = this.net.planFleet(F.kin[0], [t]); if (plan.of) { const has = g => g.kin.reduce((m, o) => m + o.trains.length, 0), g = plan.groups.filter(g => g.pool === plan.home(t.type)).reduce((a, b) => b.n - has(b) > a.n - has(a) ? b : a); F = { ...plan, trains: F.trains, groups: [{ kin: g.kin, part: 1 }] }; }
    const n = F.trains.length, need = this.net.allot(F.groups, n + 1).map((v, i) => v - F.groups[i].kin.reduce((m, o) => m + o.trains.length, 0)), g = F.groups[need.indexOf(Math.max(...need))], l = g.kin.reduce((a, b) => b.trains.length / F.share.get(b.id) < a.trains.length / F.share.get(a.id) ? b : a);      // the service furthest below its share
    t.dir = l.loop ? this.wayRound(l, t) : n % 2 ? -1 : 1; this.placeTrain(l, t, n % 2 && !l.loop ? l.stops.length - 1 : 0); l.trains.push(t); this.net.version++; this.refresh(); return yes({ train: t });
  }
  // The depot keeps trains that are off the network, at full length, until they are placed on a line or sold.
  storeTrain(id, type) {
    const l = this.net.lines.get(id); if (!l || !this.net.fleet(l).trains.some(t => t.type === type)) return no('This line has no such trains');
    const t = this.takeTrain(l, type); t.stored = this.time; this.depot.push(t); this.net.version++; this.refresh(); return yes();
  }
  stored(type) { return this.depot.filter(t => t.type === type).sort((a, b) => b.cars - a.cars); }      // longest first
  deployTrain(id, type) {        // free, but a train is out of service for a day after leaving its old line
    const l = this.net.lines.get(id), [t] = this.stored(type); if (!l) return no('Choose a line'); if (!t) return no('No such train in the depot'); const F = this.net.fleet(l), bad = this.misfit(l, type); if (bad) return no(bad);
    if (!this.net.fits(l, type)) return no(this.noRoom(F, type, this.net.maxTrains(l)));
    this.depot.splice(this.depot.indexOf(t), 1); t.delay = Math.max(0, CFG.train.moveDelay - (this.time - t.stored)); delete t.stored; return this.addTrain(F, t);
  }
  sellStored(type) {
    const t = this.stored(type).pop(); if (!t) return no('No such train in the depot');
    this.depot.splice(this.depot.indexOf(t), 1); this.money += this.net.trainRefund(t); return yes();
  }
  addCar(id) {                   // lengthens the shortest train on the line
    const l = this.net.lines.get(id), t = l && this.growable(l)[0];
    if (!t && l && this.net.longerPlan(l)) return no('Platforms are too short for longer trains'); if (!t) return no(l?.trains.length ? 'All trains are full length' : 'This line has no trains');
    if (!this.pay(this.carCost(t.type))) return no('Not enough money');
    t.cars++; return yes();
  }
  takeTrain(line, type) {
    const l = this.net.family(line).filter(o => o.trains.some(t => !type || t.type === type)).sort((a, b) => b.trains.length - a.trains.length)[0], i = l.trains.findLastIndex(t => !type || t.type === type), [t] = l.trains.splice(i, 1);
    for (const p of t.pax) this.lost(p); t.pax = []; Object.assign(this.net.lines.get(l.root), { lastOut: {}, leg: 0, legs: {} }); return t;
  }
  sellTrain(id, type) {
    const l = this.net.lines.get(id); if (!l || !this.net.fleet(l).trains.some(t => !type || t.type === type)) return no('This line has no such trains');
    this.money += this.net.trainRefund(this.takeTrain(l, type)); this.net.version++; this.refresh(); return yes();
  }
  moveTrain(from, to) {
    const a = this.net.lines.get(from), b = this.net.lines.get(to);
    if (!a || !this.net.fleet(a).trains.length) return no('This line has no trains'); if (!b || a.root === b.root) return no('Choose another line'); if (a.kind !== b.kind) return no('That line runs on another kind of track');
    const kind = this.net.family(a).filter(o => o.trains.length).sort((x, y) => y.trains.length - x.trains.length)[0].trains.at(-1).type; if (!this.net.fits(b, kind)) return no('That line is full of trains');
    const t = this.takeTrain(a, kind); t.delay = CFG.train.moveDelay; t.dir = 1; this.placeTrain(b, t, 0); b.trains.push(t);
    this.net.version++; this.refresh(); return yes();
  }
}
