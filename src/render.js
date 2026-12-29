// Draws the map, city, network and trains on a canvas. Reads the simulation, never changes it.
import { CFG, TRAINS, TRACKS } from './config.js';
import { both, isZh, tx } from './i18n.js';
import { segKey } from './network.js';
const WIDTH = { light: 0.68, metro: 1, fast: 1 };      // light track is thinner; fast track has a white centre line
import { cutPath, pathLength, pointAt } from './terrain.js';

export const PAL = {
  outside: '#dfe5e4', land: '#f4f6f3', water: '#a5d0e6', shore: '#7fb6d2', hill: '#d3e0c6', hillMark: '#a8bf93', ink: '#17252f', soft: '#647480', bad: '#d92d2d', warn: '#e89b00', good: '#12905a',
  home: '#e58a4e', job: '#4f79a8', campus: '#8a5bb5', shop: '#d8568a',
};
const FONT = 'system-ui, "Noto Sans SC", sans-serif', U = 0.088, SCALES = [1, 2, 4, 8, 16];   // U: spacing of buildings, km

const label = t => isZh() ? t.split(' ').pop() : t;      // the names above
const smooth = flat => {                              // closed ring to a rounded path
  const p = new Path2D(), n = flat.length / 2, X = i => flat[(i % n) * 2], Y = i => flat[(i % n) * 2 + 1];
  p.moveTo((X(0) + X(1)) / 2, (Y(0) + Y(1)) / 2);
  for (let i = 1; i <= n; i++) p.quadraticCurveTo(X(i), Y(i), (X(i) + X(i + 1)) / 2, (Y(i) + Y(i + 1)) / 2);
  p.closePath(); return p;
};
const join = rings => { const p = new Path2D(); for (const r of rings) p.addPath(smooth(r)); return p; };
const mix = f => f > 0.9 ? PAL.bad : f > 0.6 ? PAL.warn : PAL.good;

export class Renderer {
  constructor(canvas, sim) {
    this.cv = canvas; this.g = canvas.getContext('2d'); this.setSim(sim);
    this.resize(); this.reset();
  }
  setSim(sim) { if (this.sim?.map !== sim.map) { this.sim = sim; this.water = join(sim.map.water); this.hills = join(sim.map.hills); this.peaks = this.scatterPeaks(); } this.sim = sim; this.cityKey = null; for (const t of sim.tiles) this.plots(t); }
  // Fixed building plots spiralling out from the middle of each neighbourhood, skipping water and ridges.
  // One set per scale: zoomed out, a larger building stands for 2, 4 or 8 groups, so districts stay readable.
  plots(t) {
    const T = this.sim.terrain, spiral = (cx, cy, n, u) => { const out = []; for (let k = 0; out.length < n && k < n * 3; k++) { const a = k * 2.39996 + t.id, r = u * Math.sqrt(k + 0.4), x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r; if (T.at(x, y) === 0) out.push([x, y]); } return out.length ? out : [[cx, cy]]; };
    t.lots = SCALES.map(m => spiral(t.x, t.y, Math.ceil(130 / m), U * Math.sqrt(m))); t.yard = SCALES.map(m => spiral(t.x, t.y - 0.42, Math.ceil(40 / m), U * Math.sqrt(m)));
  }
  scatterPeaks() {
    const T = this.sim.terrain, out = []; let k = 0;
    for (let y = 0.5; y < T.h; y += 0.85) for (let x = (k++ % 2) * 0.45 + 0.3; x < T.w; x += 0.9) { const px = x + Math.sin(x * 9 + y * 5) * 0.16, py = y + Math.cos(x * 7 - y * 3) * 0.16; if ([[0, 0], [0.24, 0], [-0.24, 0], [0, -0.22]].every(([a, b]) => T.at(px + a, py + b) === 2)) out.push([px, py]); }
    return out;
  }
  resize() { const d = window.devicePixelRatio || 1; this.w = innerWidth; this.h = innerHeight; this.cv.width = this.w * d; this.cv.height = this.h * d; this.d = d; }
  // The view follows the growing city until the player moves it; `fit` hands control back.
  reset() { this.area = { ...this.sim.net.region }; this.fit(); const t = this.target(); this.cx = t.cx; this.cy = t.cy; this.z = t.z; }
  fit() { this.follow = true; }
  target() {                                          // leave room for the bars at the top and bottom
    const r = this.area, top = this.top || 74, bottom = this.bottom || 92, z = Math.min(this.w / (r.x1 - r.x0), (this.h - top - bottom) / (r.y1 - r.y0));
    return { z, cx: (r.x0 + r.x1) / 2, cy: (r.y0 + r.y1) / 2 + (bottom - top) / 2 / z };
  }
  glide() {                                           // ease the visible area outwards as districts open
    const r = this.sim.net.region; for (const k in r) this.area[k] += (r[k] - this.area[k]) * 0.03;
    if (this.follow) { const t = this.target(); this.z += (t.z - this.z) * 0.12; this.cx += (t.cx - this.cx) * 0.12; this.cy += (t.cy - this.cy) * 0.12; }
  }
  clamp() { const r = this.area; this.z = Math.max(this.target().z * 0.85, Math.min(260, this.z)); this.cx = Math.max(r.x0, Math.min(r.x1, this.cx)); this.cy = Math.max(r.y0, Math.min(r.y1, this.cy)); }
  toScreen(x, y) { return [(x - this.cx) * this.z + this.w / 2, (y - this.cy) * this.z + this.h / 2]; }
  toMap(px, py) { return [(px - this.w / 2) / this.z + this.cx, (py - this.h / 2) / this.z + this.cy]; }
  zoom(px, py, f) { const [x, y] = this.toMap(px, py); this.z *= f; this.clamp(); this.cx = x - (px - this.w / 2) / this.z; this.cy = y - (py - this.h / 2) / this.z; this.clamp(); }

  // Traces a polyline shifted sideways by `off` km, with rounded bends.
  trace(points, off = 0) {
    const g = this.g, q = points.map((p, i) => {
      const a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [p[0] - (b[1] - a[1]) / l * off, p[1] + (b[0] - a[0]) / l * off];
    });
    g.beginPath(); g.moveTo(...q[0]);
    for (let i = 1; i < q.length - 1; i++) {       // round each corner, but never further back than half of either side
      const [x, y] = q[i], ax = q[i - 1][0] - x, ay = q[i - 1][1] - y, bx = q[i + 1][0] - x, by = q[i + 1][1] - y, la = Math.hypot(ax, ay), lb = Math.hypot(bx, by), cos = la && lb ? (ax * bx + ay * by) / la / lb : 1;
      g.arcTo(x, y, ...q[i + 1], Math.min(0.22, Math.min(la, lb) / 2 * Math.sqrt(Math.max(0, (1 - cos) / (1 + cos + 1e-9)))));
    }
    g.lineTo(...q[q.length - 1]);
  }
  stroke(path, color, width, off = 0) { const g = this.g; g.strokeStyle = color; g.lineWidth = width / this.z; this.trace(path, off); g.stroke(); }
  get gap() { return (this.wide + 2.5) / this.z; }     // spacing of lines running side by side, km
  // Finds straight pieces of track that lie on top of each other, even between different pairs of stations,
  // and gives every line in such a bundle its own lane.
  lanes() {
    // How close counts as "on top of each other" depends on the zoom, in coarse steps.
    const net = this.sim.net, step = Math.round(Math.log2(this.z) * 2), key = net.version + '/' + step; if (this.laneKey === key && this.laneNet === net) return; this.laneKey = key; const tol = Math.max(0.07, Math.min(0.35, 11 / 2 ** (step / 2))); this.laneNet = net;
    const legs = [];
    for (const [key, seg] of net.segments) for (let i = 0; i + 1 < seg.path.length; i++) {
      let [ax, ay] = seg.path[i], [bx, by] = seg.path[i + 1]; const len = Math.hypot(bx - ax, by - ay); if (len < 0.02) continue;
      if (bx - ax < -1e-6 || (Math.abs(bx - ax) <= 1e-6 && by < ay)) [ax, ay, bx, by] = [bx, by, ax, ay];      // one direction for all, so lanes line up
      legs.push({ key, i, ax, ay, bx, by, ux: (bx - ax) / len, uy: (by - ay) / len, len, lines: [...seg.lines], group: null });
    }
    const together = (a, b) => {
      if (Math.abs(a.ux * b.uy - a.uy * b.ux) > 0.06) return false;
      const along = (x, y) => (x - a.ax) * a.ux + (y - a.ay) * a.uy, off = (x, y) => Math.abs((y - a.ay) * a.ux - (x - a.ax) * a.uy), t = [along(b.ax, b.ay), along(b.bx, b.by)];
      return off(b.ax, b.ay) < tol && off(b.bx, b.by) < tol && Math.min(a.len, Math.max(...t)) - Math.max(0, Math.min(...t)) > 0.05;
    };
    for (const leg of legs) if (!leg.group) { const g = leg.group = { lines: new Set(), ref: leg }, todo = [leg]; while (todo.length) { const a = todo.pop(); a.lines.forEach(l => g.lines.add(net.lines.get(l)?.root ?? l)); for (const b of legs) if (!b.group && together(a, b)) { b.group = g; todo.push(b); } } }
    this.lane = new Map(); for (const l of legs) { l.order = [...l.group.lines].sort((a, b) => a - b); const R = l.group.ref; l.shift = Math.max(-tol, Math.min(tol, ((l.ay + l.by) / 2 - R.ay) * R.ux - ((l.ax + l.bx) / 2 - R.ax) * R.uy)); this.lane.set(l.key + '/' + l.i, l); }
    for (const s of net.stations.values()) s.fedTiles = s.buses ? this.sim.tiles.filter(t => t.access.some(a => a.feed && a.s === s.id)) : [];
  }
  // One line's own path along a piece of track, moved sideways into its lane.
  lanePath(key, seg, id) {
    const p = seg.path, legs = []; for (let i = 0; i + 1 < p.length; i++) { const l = this.lane.get(key + '/' + i); if (l) legs.push({ i, nx: -l.uy, ny: l.ux, o: (l.order.indexOf(id) - (l.order.length - 1) / 2) * this.gap - l.shift }); }
    if (!legs.length) return p;
    const at = (q, l) => [q[0] + l.nx * l.o, q[1] + l.ny * l.o], out = [at(p[0], legs[0])];
    for (let k = 1; k < legs.length; k++) { const a = legs[k - 1], b = legs[k], q = p[b.i], det = a.nx * b.ny - a.ny * b.nx; const m = Math.abs(det) > 0.2 && [q[0] + (a.o * b.ny - b.o * a.ny) / det, q[1] + (a.nx * b.o - b.nx * a.o) / det];
      if (m && Math.hypot(m[0] - q[0], m[1] - q[1]) <= 2 * Math.max(Math.abs(a.o), Math.abs(b.o)) + 1e-9) out.push(m); else out.push(at(q, a), at(q, b)); }      // a sharp turn gets a flat corner, not a long spike
    out.push(at(p[p.length - 1], legs[legs.length - 1])); return out;
  }
  layPaths() {
    this.lanes(); const net = this.sim.net, key = this.laneKey + '/' + this.z; if (this.pathKey === key && this.pathNet === net) return; this.pathKey = key; this.pathNet = net; this.paths = []; this.whole = new Map();
    for (const l of net.lines.values()) {
      const all = [], n = l.stops.length;
      net.lineSegments(l).forEach((key, k) => { const seg = net.segments.get(key), pts = this.lanePath(key, seg, l.root); seg.runs ||= this.sim.terrain.runs(seg.path).filter(r => r.type); this.paths.push({ id: l.id, key, seg, pts, scale: pathLength(pts) / Math.max(0.01, pathLength(seg.path)) }); all.push(...(seg.a === l.stops[k % n] ? pts : [...pts].reverse())); });
      this.whole.set(l.id, all);
    }
  }
  get wide() { return Math.max(5, Math.min(8, this.z * 0.13)); }                 // line width in pixels

  draw(ui) {
    this.glide(); if (ui.home) { const r = this.area; this.z = Math.max(this.w / (r.x1 - r.x0), this.h / (r.y1 - r.y0)) * 1.5; this.cx = 24 - this.w * 0.12 / this.z; this.cy = 22.5; } this.layPaths(); const { g, sim, z } = this, net = sim.net, px = 1 / z, A = this.area, view = ui.layer;
    g.setTransform(this.d, 0, 0, this.d, 0, 0); g.fillStyle = PAL.outside; g.fillRect(0, 0, this.w, this.h);
    g.save(); g.translate(this.w / 2 - this.cx * z, this.h / 2 - this.cy * z); g.scale(z, z);
    g.beginPath(); g.roundRect(A.x0, A.y0, A.x1 - A.x0, A.y1 - A.y0, 0.5); g.clip();
    g.fillStyle = PAL.land; g.fillRect(A.x0, A.y0, A.x1 - A.x0, A.y1 - A.y0);
    g.fillStyle = PAL.hill; g.fill(this.hills, 'evenodd');
    g.strokeStyle = PAL.hillMark; g.lineWidth = 1.6 * px; g.lineCap = g.lineJoin = 'round'; g.beginPath();
    for (const [x, y] of this.peaks) { g.moveTo(x - 0.17, y + 0.1); g.lineTo(x, y - 0.12); g.lineTo(x + 0.17, y + 0.1); } g.stroke();
    g.fillStyle = PAL.water; g.fill(this.water, 'evenodd'); g.strokeStyle = PAL.shore; g.lineWidth = 1.5 * px; g.stroke(this.water);
    const old = sim.map.old; if (old) { g.beginPath(); old.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath(); g.fillStyle = '#ecdcc3'; g.fill(); g.strokeStyle = '#a5784a'; g.lineWidth = 1.5 * px; g.setLineDash([7 * px, 5 * px]); g.stroke(); g.setLineDash([]); g.fillStyle = PAL.water; g.fill(this.water, 'evenodd'); }
    this.features();

    if (view === 'coverage') this.coverage(); if (view === 'growth') this.pull();
    this.buildings(view);
    if (ui.flows) this.flows(ui.flows);
    this.reach(ui);

    for (const seg of net.segments.values()) this.crossings(seg);
    this.lines(ui);
    for (const s of net.stations.values()) if (s.buses) this.feeder(s);
    if (ui.quote) this.draft(ui);
    if (ui.rubber) { g.setLineDash([2 * px, 9 * px]); this.stroke(ui.rubber, PAL.ink, 4); g.setLineDash([]); }
    for (const l of net.lines.values()) for (const t of l.trains) if (t.delay <= 0) this.train(l, t);
    this.marks = []; this.ended = new Set(); for (const l of net.lines.values()) this.lineEnds(l, ui);
    for (const s of net.stations.values()) this.station(s, ui);
    if (ui.home) { g.restore(); return; }       // backdrop of the start page: no labels or warnings
    for (const p of sim.projects.shown) if (p.stage !== 'over') this.project(p);
    for (const t of sim.tiles) if (t.stranded.length > 2 || t.inbound.length > 2) this.stranded(t);
    g.restore(); this.labels(ui);
  }
  features() {
    const g = this.g; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const [x, y, a, text, kind] of this.sim.map.features)   /* names of rivers and ridges: x, y in km, angle, text */ { g.save(); g.translate(x, y); g.rotate(a); g.font = `italic ${kind === 1 ? 500 : 600} ${Math.min(0.34, 13 / this.z)}px ${FONT}`; g.fillStyle = kind === 1 ? '#3b7fa3' : kind === 3 ? '#80562a' : '#6d8757'; if (kind === 2) { g.strokeStyle = PAL.hill; g.lineWidth = 5 / this.z; g.strokeText(label(text), 0, 0); } g.fillText(label(text), 0, 0); g.restore(); }
  }

  // ---- the city ----
  // Houses for residents, blocks for jobs, gabled halls for campuses. Pale: no metro in reach.
  buildings(view) {
    const g = this.g, sim = this.sim; let lv = SCALES.findIndex(m => U * Math.sqrt(m) * this.z >= 8.5); if (lv < 0) lv = SCALES.length - 1;
    let sum = 0; for (const t of sim.tiles) sum += t.homes + t.jobs * 1.001 + t.campus * 1.01;
    const key = [lv, view, sim.day, sum.toFixed(3), sim.net.version, [...sim.inService].join()].join('|');
    if (key !== this.cityKey) { this.cityKey = key; this.city = this.layout(view, lv); }     // rebuilt only when the city changes
    for (const s of this.city) { g.globalAlpha = s.alpha; g.fillStyle = s.color; g.fill(s.path); }
    g.globalAlpha = 1;
  }
  // A neighbourhood first fills up with low buildings; after that they grow taller, so a dense area looks dense.
  // What was added in the last three days is bright; in the growth view, what was added in the last week is green.
  layout(view, lv) {
    const sets = new Map(), m = SCALES[lv], u = U * Math.sqrt(m) * 0.94, plots = Math.max(4, Math.ceil(20 / m)), add = (color, alpha, fn) => { const k = color + alpha; let p = sets.get(k); if (!p) sets.set(k, p = { color, alpha, path: new Path2D() }); fn(p.path); };
    const top = f => f <= 1 ? 0 : 0.8 * Math.min(f - 1, 3) + 0.4 * Math.max(0, Math.min(f, 14) - 4);      // extra height, in building widths, for f storeys
    for (const t of this.sim.tiles) {
      if (!t.homes && !t.jobs && !t.campus) continue;
      const lots = t.lots[lv], yard = t.yard[lv], on = this.sim.served(t), fresh = view === 'growth', a = view === 'load' ? 0.22 : fresh ? 0.45 : on || view === 'coverage' ? 1 : 0.5, tint = c => view === 'coverage' ? (on ? PAL.good : PAL.bad) : c, mark = fresh ? '#0a7a45' : '#ffb400', gain = fresh ? this.sim.demand.gain(t) : view === 'city' ? this.sim.demand.gain(t, 3) : null;
      const row = (n, more, shift, color, draw) => {
        const all = Math.ceil(n / m), old = Math.min(all, Math.ceil((n - more) / m)), floors = (units, k) => Math.floor(units / plots) + (k < units % plots ? 1 : 0);
        for (let k = Math.min(plots, all) - 1; k >= 0; k--) {
          const [x, y] = lots[(k * 2 + shift) % lots.length], f = floors(all, k), f0 = Math.min(f, floors(old, k)), s = u * 0.44, base = y + s, H = u * (0.86 + top(f)), H0 = f0 ? u * (0.86 + top(f0)) : 0;
          if (f0) add(tint(color), a, p => draw(p, x, s, base, H0, f === f0)); if (f > f0) add(mark, fresh ? 1 : a, p => draw(p, x, s, base - H0, H - H0, true));
          if (f > 1 && lv < 3) add('#ffffff', 0.55, p => { const n = Math.min(f, 7); for (let q = 1; q < n; q++) p.rect(x - s, base - H * q / n, s * 2, u * 0.08); });
        }
      };
      row(t.homes, gain?.homes || 0, 0, PAL.home, (p, x, s, b, h, roof) => { const r = roof ? Math.min(h, s) : 0; p.moveTo(x - s, b); p.lineTo(x - s, b - h + r); p.lineTo(x, b - h); p.lineTo(x + s, b - h + r); p.lineTo(x + s, b); p.closePath(); });
      row(t.jobs, gain?.jobs || 0, 1, PAL.job, (p, x, s, b, h) => p.rect(x - s * 0.9, b - h, s * 1.8, h));
      if (t.campus) add(tint(PAL.campus), a, p => { for (let k = 0; k < Math.min(Math.ceil(t.campus / m), Math.ceil(40 / m)); k++) { const [x, y] = yard[k % yard.length], s = u * 0.55; p.moveTo(x - s, y + s * 0.7); p.lineTo(x, y - s); p.lineTo(x + s, y + s * 0.7); p.closePath(); } });
    }
    return [...sets.values()];
  }
  pull() {                                            // metro-led growth: the greener, the faster; red ring: held back by crowding
    const g = this.g, px = 1 / this.z, cap = CFG.pull.cap;
    for (const t of this.sim.tiles) { const v = (t.pull.homes + t.pull.jobs) / 2; if (v < 0.008) continue; g.fillStyle = `rgba(18,144,90,${0.05 + 0.25 * Math.min(1, v / cap)})`; g.beginPath(); g.arc(t.x, t.y, CFG.tile.size * 0.56, 0, 7); g.fill(); if (t.held) { g.strokeStyle = PAL.bad; g.lineWidth = 2 * px; g.setLineDash([4 * px, 4 * px]); g.stroke(); g.setLineDash([]); } }
  }
  coverage() {
    const g = this.g; g.fillStyle = '#12905a1f'; const p = new Path2D();
    for (const s of this.sim.net.stations.values()) if (this.sim.inService.has(s.id)) { p.moveTo(s.x + CFG.station.walk, s.y); p.arc(s.x, s.y, CFG.station.walk, 0, 7); }
    g.fill(p);
  }
  feeder(s) {                                         // little buses shuttling to the neighbourhoods they serve
    const g = this.g, px = 1 / this.z, homes = (s.fedTiles || []).filter(t => t.homes + t.jobs + t.campus); g.strokeStyle = '#7a5536'; g.lineWidth = 1.6 * px; g.setLineDash([2 * px, 5 * px]);
    for (const t of homes) { g.beginPath(); g.moveTo(s.x, s.y); g.lineTo(t.x, t.y); g.stroke(); } g.setLineDash([]);
    for (let b = 0; b < s.buses && homes.length; b++) {
      const u = this.sim.time / 5 + b * 0.77 + s.id * 0.31, t = homes[(Math.floor(u) * (b + 1) + b) % homes.length], f = 1 - Math.abs((u % 1) * 2 - 1), x = s.x + (t.x - s.x) * f, y = s.y + (t.y - s.y) * f;
      g.fillStyle = '#fff'; g.beginPath(); g.roundRect(x - 7 * px, y - 5 * px, 14 * px, 10 * px, 3 * px); g.fill(); g.fillStyle = '#7a5536'; g.beginPath(); g.roundRect(x - 5.5 * px, y - 3.5 * px, 11 * px, 7 * px, 2 * px); g.fill(); g.fillStyle = '#fff'; for (let i = 0; i < 3; i++) g.fillRect(x + (-4 + i * 3) * px, y - 2 * px, 2 * px, 2.4 * px);
    }
  }
  flows(list) {
    const g = this.g; g.strokeStyle = PAL.ink;
    for (const f of list) { g.globalAlpha = 0.32; g.lineWidth = Math.min(9, 1.2 + f.n * 0.9) / this.z; g.beginPath(); g.moveTo(f.a.x, f.a.y); g.quadraticCurveTo((f.a.x + f.b.x) / 2 + (f.b.y - f.a.y) * 0.14, (f.a.y + f.b.y) / 2 - (f.b.x - f.a.x) * 0.14, f.b.x, f.b.y); g.stroke(); }
    g.globalAlpha = 1;
  }
  reach(ui) {                                         // walking range, with a link to every neighbourhood served
    const g = this.g, net = this.sim.net, sel = ui.selected?.type === 'station' ? net.stations.get(ui.selected.id) : null;
    const at = ui.ghost || sel; if (!at) return;
    const tiles = ui.ghost ? ui.ghost.serves || [] : this.sim.tiles.filter(t => t.access.some(a => a.s === sel.id && !a.feed)), color = ui.ghost && !ui.ghost.serves ? PAL.bad : PAL.good, px = 1 / this.z;
    g.fillStyle = color + '1c'; g.strokeStyle = color; g.lineWidth = 1.5 * px; g.setLineDash([5 * px, 5 * px]); g.beginPath(); g.arc(at.x, at.y, CFG.station.walk, 0, 7); g.fill(); g.stroke(); g.setLineDash([]);
    if (sel?.buses && !ui.ghost) { g.strokeStyle = '#7a5536'; g.setLineDash([3 * px, 6 * px]); g.beginPath(); g.arc(at.x, at.y, CFG.feeder.reach, 0, 7); g.stroke(); g.setLineDash([]); g.strokeStyle = color; }
    g.lineWidth = 2 * px; for (const t of tiles) if (t.homes + t.jobs + t.campus) { g.beginPath(); g.moveTo(at.x, at.y); g.lineTo(t.x, t.y); g.stroke(); g.fillStyle = color; g.beginPath(); g.arc(t.x, t.y, 3.5 * px, 0, 7); g.fill(); }
    if (ui.ghost) { g.fillStyle = '#fff'; g.strokeStyle = color; g.lineWidth = 3.5 * px; g.beginPath(); g.arc(at.x, at.y, 8 * px, 0, 7); g.fill(); g.stroke(); }
  }

  // ---- lines ----
  crossings(seg) {                                    // a bridge deck over rivers, a portal at each end of a tunnel
    seg.runs ||= this.sim.terrain.runs(seg.path).filter(r => r.type); const g = this.g, px = 1 / this.z, n = Math.max(1, ...seg.path.map((_, i) => this.lane.get(segKey(seg.a, seg.b, seg.kind) + '/' + i)?.order.length || 1)), w = this.wide + (n - 1) * this.gap * this.z;
    g.lineCap = 'butt';
    for (const r of seg.runs) if (r.type === 1) { const p = cutPath(seg.path, r.from - 0.06, r.to + 0.06); this.stroke(p, '#54646f', w + 9); this.stroke(p, '#ffffff', w + 5.5); }
    for (const r of seg.runs) if (r.type === 2) for (const d of [r.from, r.to]) { const [x, y, a] = pointAt(seg.path, d); g.strokeStyle = '#54646f'; g.lineWidth = 4 * px; g.beginPath(); g.moveTo(x - Math.sin(a) * (w / 2 + 6) * px, y + Math.cos(a) * (w / 2 + 6) * px); g.lineTo(x + Math.sin(a) * (w / 2 + 6) * px, y - Math.cos(a) * (w / 2 + 6) * px); g.stroke(); }
    g.lineCap = 'round';
  }
  // Borders first, then colours, so no line hides the one beside it.
  lines(ui) {
    const g = this.g, w = this.wide, px = 1 / this.z, net = this.sim.net, rails = ui.tool === 'track' || ui.selected?.type === 'track', root = net.lines.get(ui.active)?.root; const own = new Map(), todo = [];
    // Track no line uses: pale, with sleepers. The selected track is outlined.
    const pick = ui.selected?.type === 'track' ? net.segments.get(ui.selected.key) : null; if (pick) this.stroke(pick.path, PAL.ink, w + 9);
    for (const s of net.segments.values()) if (!s.lines.size) { const k = WIDTH[s.kind]; this.stroke(s.path, '#ffffff', w * k + 4); this.stroke(s.path, '#8b989f', w * k); g.lineCap = 'butt'; g.setLineDash([2 * px, 6 * px]); this.stroke(s.path, '#ffffff', w * k * 0.6); g.setLineDash([]); g.lineCap = 'round'; }
    // Four tracks: a wider bed with a dark edge.
    const four = rails ? [] : this.paths.filter(p => p.seg.pairs > 1); for (const p of four) this.stroke(p.pts, PAL.ink, w * WIDTH[p.seg.kind] + 11); for (const p of four) this.stroke(p.pts, '#ffffff', w * WIDTH[p.seg.kind] + 7.5);
    // Services of one line share track: draw each stretch once, for the busiest service on it.
    for (const p of this.paths) { if (!own.has(p.id)) own.set(p.id, []); own.get(p.id).push(p); }
    const drawn = new Set(); for (const l of [...net.lines.values()].sort((a, b) => !!a.own - !!b.own || b.load - a.load)) {
      if (l.stops.length < 2) continue; const parts = own.get(l.id) || [], fresh = parts.map(p => !drawn.has(l.root + '/' + p.key)); parts.forEach(p => drawn.add(l.root + '/' + p.key));
      if (fresh.every(Boolean) && ui.layer !== 'load') todo.push([l, this.whole.get(l.id)]); else parts.forEach((p, i) => { if (fresh[i]) todo.push([l, p.pts, Math.max(this.sim.fullness(l.root, p.seg.a, p.seg.b), this.sim.fullness(l.root, p.seg.b, p.seg.a)), p.seg]); });
    }
    todo.reverse(); for (const [l, p] of todo) if (l.root === root) this.stroke(p, PAL.ink, w + 8);
    for (const [l, p] of todo) this.stroke(p, '#ffffff', w * WIDTH[l.kind] + 4);
    for (const [l, p, full, seg] of todo) {
      const load = ui.layer === 'load'; g.globalAlpha = rails ? 0.3 : ui.active != null && root !== l.root ? 0.45 : 1;
      this.stroke(p, load ? (net.running(l) ? mix(full) : '#8a979f') : l.color, load ? w * (seg?.pairs > 1 ? 1.4 : 0.6 + Math.min(1, full) * 0.4) : w * WIDTH[l.kind]); if (load && seg?.pairs > 1) this.stroke(p, '#ffffff', w * 0.35); if (l.kind === 'fast' && !load) this.stroke(p, '#ffffff', w * 0.26);
    }
    g.globalAlpha = 1; if (rails) for (const s of net.segments.values()) this.rails(s, s === pick);
    if (rails) { g.font = `800 ${11 * px}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; for (const s of net.segments.values()) { if (this.z < 24 && s !== pick) continue; const u = net.trackUse(s) / net.trackLimit(s), [x, y] = pointAt(s.path, s.price.length / 2), t = Math.round(u * 100) + '%', r = g.measureText(t).width / 2 + 5 * px; g.fillStyle = mix(u); g.beginPath(); g.roundRect(x - r, y - 8 * px, r * 2, 16 * px, 5 * px); g.fill(); g.fillStyle = '#fff'; g.fillText(t, x, y); } }
    g.lineCap = 'butt'; g.setLineDash([5 * px, 5 * px]); for (const p of this.paths) for (const r of p.seg.runs) if (r.type === 2) this.stroke(cutPath(p.pts, r.from * p.scale, r.to * p.scale), '#ffffffb0', w * 0.55); g.setLineDash([]); g.lineCap = 'round'; g.globalAlpha = 1;
  }
  // The Track tool shows the tracks themselves: one thin line each, 2 for a pair and 4 for two pairs, coloured by how full they are.
  rails(s, picked) {
    const net = this.sim.net, n = (s.pairs || 1) * 2, each = 2.2 * WIDTH[s.kind], step = each + 2, bed = n * step + 3, color = s.lines.size ? mix(net.trackUse(s) / net.trackLimit(s)) : '#8b989f';
    this.stroke(s.path, picked ? PAL.ink : '#54646f', bed + (picked ? 6 : 2)); this.stroke(s.path, '#ffffff', bed); for (let i = 0; i < n; i++) this.stroke(s.path, color, each, (i - (n - 1) / 2) * step / this.z);
  }
  draft(ui) {
    const g = this.g, px = 1 / this.z, w = this.wide, q = ui.quote;
    for (const s of q.segs) {
      this.stroke(s.path, '#ffffff', w + 6); g.setLineDash([10 * px, 10 * px]); this.stroke(s.path, q.problem ? PAL.bad : ui.draftColor, w); g.setLineDash([]);
      for (const r of this.sim.terrain.runs(s.path)) if (r.type) {
        const c = r.type === 1 ? '#0f6c9c' : '#4f7336', [x, y] = pointAt(s.path, (r.from + r.to) / 2), C = CFG.cost, cost = (r.type === 1 ? (r.to - r.from) * C.river + C.riverFixed : (r.to - r.from) * C.hill + C.hillFixed) * this.sim.net.cut('cross') * TRACKS[s.kind].rate, text = tx(`${r.type === 1 ? 'Bridge' : 'Tunnel'} ${Math.round(cost)}`);
        this.stroke(cutPath(s.path, r.from, r.to), c, w); if (s.shared) continue;
        g.font = `700 ${12.5 * px}px ${FONT}`; const tw = g.measureText(text).width / 2 + 8 * px; g.fillStyle = c; g.beginPath(); g.roundRect(x - tw, y - 31 * px, tw * 2, 21 * px, 10 * px); g.fill(); g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, x, y - 20 * px);
      }
    }
  }
  bullet(x, y, r, color, text) { const g = this.g; g.fillStyle = color; g.strokeStyle = '#fff'; g.lineWidth = 2 / this.z; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); g.stroke(); g.fillStyle = '#fff'; g.font = `800 ${r * 1.25}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, x, y + r * 0.08); }
  lineEnds(l, ui) {                                   // numbered bullets beyond both ends of the line
    if (l.own || l.stops.length < 2) return; const net = this.sim.net, px = 1 / this.z, ends = l.loop ? [[l.stops[0], l.stops[1]]] : [[l.stops[0], l.stops[1]], [l.stops.at(-1), l.stops.at(-2)]];
    const root = net.lines.get(ui.active)?.root;
    for (const [a, b] of ends) {
      if (this.ended.has(l.root + '/' + a)) continue; this.ended.add(l.root + '/' + a);      // branches ending together share one number
      const whole = this.whole.get(l.id), p = a === l.stops[0] ? whole : [...whole].reverse(), s = { x: p[0][0], y: p[0][1] }, d = Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]) || 1;
      const others = net.linesAt(a).filter(o => o.root < l.root && (o.stops[0] === a || o.stops.at(-1) === a)).length, turn = others * 0.9 + (l.loop ? 1.57 : 0), ux = -(p[1][0] - p[0][0]) / d, uy = -(p[1][1] - p[0][1]) / d, vx = ux * Math.cos(turn) - uy * Math.sin(turn), vy = ux * Math.sin(turn) + uy * Math.cos(turn);
      this.g.globalAlpha = ui.active != null && root !== l.root ? 0.45 : 1; const x = s.x + vx * 27 * px, y = s.y + vy * 27 * px; this.stroke([[s.x, s.y], [x, y]], l.color, 3); this.bullet(x, y, 9.5 * px, l.color, l.num); this.marks.push([x, y, 11]); this.g.globalAlpha = 1;
    }
  }

  // ---- stations ----
  ring(x, y, r, o) { if (!o.crowd) return; const g = this.g; g.lineWidth = 6 / this.z; g.strokeStyle = '#d92d2d38'; g.beginPath(); g.arc(x, y, r, 0, 7); g.stroke(); g.strokeStyle = PAL.bad; g.beginPath(); g.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, o.crowd / CFG.crowd.limit)); g.stroke(); }
  // Ordinary stop: circle ringed in its line's colour. Interchange: black-ringed capsule holding a dot per line.
  // Extra floors: bars beneath. Extra platforms: a second ring. No line: grey and dashed.
  station(s, ui) {
    const g = this.g, px = 1 / this.z, net = this.sim.net, lines = net.linesAt(s.id), cap = net.capacity(s.id), n = s.queue.length, k = Math.max(0.8, Math.min(1.2, this.z / 55)) * px, many = lines.length > 1;
    const on = ui.hover === s.id || ui.path?.includes(s.id) || (ui.selected?.type === 'station' && ui.selected.id === s.id), r = (many ? 11 : 8.5) * k, half = many ? (lines.length - 1) * 5.5 * k : 0;
    const shape = e => { g.beginPath(); g.roundRect(s.x - half - r - e, s.y - r - e, 2 * (half + r + e), 2 * (r + e), r + e); };
    if (on) { g.fillStyle = '#17252f2e'; shape(8 * k); g.fill(); }
    if (s.platforms) { g.fillStyle = '#fff'; g.strokeStyle = PAL.ink; g.lineWidth = (s.platforms > 2 ? 3.4 : 1.8) * k; shape(4.5 * k); g.fill(); g.stroke(); }
    g.fillStyle = '#fff'; g.strokeStyle = many ? PAL.ink : lines[0]?.color || '#8a979f'; g.lineWidth = 3.8 * k; if (!lines.length) g.setLineDash([4 * k, 5 * k]); shape(0); g.fill(); g.stroke(); g.setLineDash([]);
    if (many) lines.forEach((l, i) => { g.fillStyle = l.color; g.beginPath(); g.arc(s.x + (i - (lines.length - 1) / 2) * 11 * k, s.y, 4.4 * k, 0, 7); g.fill(); });
    else if (lines.length) { g.fillStyle = PAL.ink; g.beginPath(); g.arc(s.x, s.y, 2.6 * k, 0, 7); g.fill(); }
    for (let f = 0; f < s.floors; f++) { g.fillStyle = PAL.ink; g.fillRect(s.x - 7 * k, s.y + r + (5 + (s.platforms ? 3 : 0) + f * 4) * k, 14 * k, 2.4 * k); }
    if (s.mall) {                // a shopping bag, with a dot for each step
      const x = s.x - half - r - 15 * k, y = s.y; g.fillStyle = '#c2417c'; g.beginPath(); g.roundRect(x - 6 * k, y - 4 * k, 12 * k, 11 * k, 2 * k); g.fill(); g.strokeStyle = '#c2417c'; g.lineWidth = 1.8 * k; g.beginPath(); g.arc(x, y - 4 * k, 3.2 * k, Math.PI, 0); g.stroke();
      g.fillStyle = '#fff'; for (let i = 0; i < s.mall; i++) { g.beginPath(); g.arc(x + (i - (s.mall - 1) / 2) * 3.4 * k, y + 1.6 * k, 1.2 * k, 0, 7); g.fill(); }
    }
    this.ring(s.x, s.y, half + r + 10 * k, s);
    if (!n) return;
    // Waiting people, and a gauge once the platform is filling up
    const x0 = s.x + half + r + 9 * k, f = n / cap, step = 5.4 * k, shown = Math.min(n, 24); g.fillStyle = f > 1 ? PAL.bad : PAL.ink;
    for (let i = 0; i < shown; i++) { const x = x0 + (i % 8) * step, y = s.y - 9 * k + Math.floor(i / 8) * 8 * k; g.beginPath(); g.arc(x, y, 1.7 * k, 0, 7); g.fill(); g.beginPath(); g.roundRect(x - 1.9 * k, y + 1.8 * k, 3.8 * k, 3.6 * k, [1.8 * k, 1.8 * k, 0, 0]); g.fill(); }
    if (f > 0.5) { const w = 44 * k, y = s.y + 16 * k; g.fillStyle = '#17252f22'; g.beginPath(); g.roundRect(x0 - 2 * k, y, w, 5 * k, 2.5 * k); g.fill(); g.fillStyle = mix(f); g.beginPath(); g.roundRect(x0 - 2 * k, y, w * Math.min(1, f), 5 * k, 2.5 * k); g.fill(); g.font = `700 ${11.5 * k}px ${FONT}`; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(`${n}/${cap}`, x0 + w + 2 * k, y + 2.5 * k); }
  }
  project(p) {                                        // a sign over the site; dashed with a countdown ring until it opens
    const g = this.g, px = 1 / this.z, y = p.y - 34 * px, r = 14 * px, wait = p.stage === 'planned'; this.marks.push([p.x, y, 17]);
    g.strokeStyle = p.color; g.lineWidth = 2 * px; if (wait) { g.setLineDash([5 * px, 5 * px]); g.beginPath(); g.arc(p.x, p.y, CFG.station.walk, 0, 7); g.stroke(); g.setLineDash([]); }
    g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(p.x, y); g.stroke(); g.fillStyle = p.color; g.beginPath(); g.arc(p.x, p.y, 3.5 * px, 0, 7); g.fill();
    g.fillStyle = wait ? '#fff' : p.color; g.strokeStyle = wait ? p.color : '#fff'; g.lineWidth = 2.5 * px; g.beginPath(); g.roundRect(p.x - r, y - r, 2 * r, 2 * r, 5 * px); g.fill(); g.stroke();
    g.fillStyle = wait ? p.color : '#fff'; g.font = `700 ${16 * px}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(p.icon, p.x, y + px);
  }
  // Round badge: residents who can't leave. Square badge: workers who can't get here.
  stranded(t) {
    const g = this.g, px = 1 / this.z, both = t.stranded.length > 2 && t.inbound.length > 2; this.ring(t.x, t.y, 22 * px, t);
    const badge = (n, cap, square, x) => {
      const over = n > cap, r = 12 * px; g.fillStyle = over ? PAL.bad : '#fff'; g.strokeStyle = over ? '#fff' : PAL.bad; g.lineWidth = 2 * px; g.beginPath(); if (square) g.roundRect(x - r, t.y - r, 2 * r, 2 * r, 3 * px); else g.arc(x, t.y, r, 0, 7); g.fill(); g.stroke();
      g.fillStyle = over ? '#fff' : PAL.bad; g.font = `800 ${13 * px}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(n, x, t.y + 0.7 * px);
    };
    if (t.stranded.length > 2) badge(t.stranded.length, this.sim.strandCap(t), false, t.x - (both ? 13 * px : 0));
    if (t.inbound.length > 2) badge(t.inbound.length, CFG.tile.inbound, true, t.x + (both ? 13 * px : 0));
  }
  // Each carriage is drawn separately and fills up from the back. Express trains have a nose.
  train(l, t) {
    const g = this.g, px = 1 / this.z, j = t.to ?? l.stops[this.sim.net.nextIndex(l, l.stops.indexOf(t.at), t.dir)], seg = this.sim.net.segment(t.at, j, l.kind); if (!seg) return;
    const lane = this.paths.find(p => p.id === l.id && p.seg === seg); if (!lane) return;
    const rev = seg.a !== t.at, len = seg.price.length, d = t.to == null ? 0 : Math.min(len, t.dist), [x, y, a] = pointAt(lane.pts, (rev ? len - d : d) * lane.scale);
    const k = Math.max(0.95, Math.min(1.25, this.z / 55)) * px, T = TRAINS[t.type], H = { light: 9, standard: 12, heavy: 17, express: 11 }[t.type] * k, C = (t.type === 'heavy' ? 11 : t.type === 'light' ? 8 : 10) * k, L = t.cars * C, cap = T.cap;
    g.save(); g.translate(x, y); g.rotate(rev ? a + Math.PI : a); g.fillStyle = '#fff'; g.beginPath(); g.roundRect(-L / 2 - 2 * k, -H / 2 - 2 * k, L + 4 * k, H + 4 * k, 4 * k); g.fill();
    for (let c = 0; c < t.cars; c++) {
      const cx = -L / 2 + c * C, front = c === t.cars - 1, f = Math.max(0, Math.min(1, t.pax.length / cap - c)), rad = front && t.type === 'express' ? [k, H / 2, H / 2, k] : front ? [k, 3 * k, 3 * k, k] : k;
      g.fillStyle = T.tint; g.beginPath(); g.roundRect(cx + 0.6 * k, -H / 2, C - 1.2 * k, H, rad); g.fill();
      g.fillStyle = t.type === 'express' ? PAL.ink : '#ffffff'; g.globalAlpha = 0.95; g.fillRect(cx + 2 * k, H / 2 - 2 * k - (H - 4 * k) * f, C - 4 * k - (front && t.type === 'express' ? 2 * k : 0), (H - 4 * k) * f); g.globalAlpha = 1;
    }
    g.fillStyle = l.color; g.fillRect(-L / 2 + k, -H / 2 - 2 * k, L - 2 * k, 2.2 * k); g.restore();
    if (l.own && this.z > 20) { const w = 6.5 * k, ty = y - H / 2 - 10 * k; g.fillStyle = l.color; g.strokeStyle = '#fff'; g.lineWidth = 1.5 * k; g.beginPath(); g.roundRect(x - w, ty - w, 2 * w, 2 * w, 3 * k); g.fill(); g.stroke(); g.fillStyle = '#fff'; g.font = `800 ${9.5 * k}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText([...label(l.label)][0], x, ty + 0.5 * k); }      // first letter of a rapid or short run
  }
  labels(ui) {                                        // stations first, then districts where there is room
    const g = this.g, boxes = [], A = this.area, free = (x, y, w, h) => { const b = [x - w / 2, y, x + w / 2, y + h]; if (boxes.some(o => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1])) return false; boxes.push(b); return true; };
    const text = (s, x, y, color) => { g.strokeStyle = '#f4f6f3ee'; g.lineWidth = 4; g.lineJoin = 'round'; g.strokeText(s, x, y); g.fillStyle = color; g.fillText(s, x, y); };
    g.textAlign = 'center'; g.textBaseline = 'top';
    const net = this.sim.net, mark = (mx, my, r) => { const [x, y] = this.toScreen(mx, my); boxes.push([x - r, y - r, x + r, y + r]); }, near = (s, c) => Math.hypot(s.x - c.x, s.y - c.y) < 1.8;
    for (const s of net.stations.values()) mark(s.x, s.y, 13);
    for (const [x, y, r] of this.marks) mark(x, y, r);
    for (const t of this.sim.tiles) if (t.stranded.length > 2 || t.inbound.length > 2) mark(t.x, t.y, t.crowd ? 24 : 13);
    const named = new Set();
    if (this.z > 24) for (const s of [...net.stations.values()].sort((a, b) => (ui.hover === b.id) - (ui.hover === a.id) || net.linesAt(b.id).length - net.linesAt(a.id).length)) {
      const [x, y] = this.toScreen(s.x, s.y); g.font = `600 12.5px ${FONT}`; const name = tx(s.name), w = g.measureText(name).width, dy = 15 + s.floors * 4 + (s.platforms ? 4 : 0);
      for (const [ox, oy] of [[0, dy], [0, -31], [w / 2 + 19, -7], [-w / 2 - 19, -7]]) if (free(x + ox, y + oy, w, 14)) { text(name, x + ox, y + oy, PAL.ink); named.add(s); break; }
    }
    for (const p of this.sim.projects.planned) { const [x, y] = this.toScreen(p.x, p.y), s = tx(`${p.name}: ${Math.max(1, Math.ceil(p.open - this.sim.time / CFG.day))} days`); g.font = `700 13px ${FONT}`; const w = g.measureText(s).width; for (const dy of [-68, 14, 32]) if (free(x, y + dy, w, 16)) { text(s, x, y + dy, p.color); break; } }
    const gains = ui.layer === 'growth' ? this.sim.demand.gains : null;
    for (const c of this.sim.demand.centres) {
      const [x, y] = this.toScreen(c.x, c.y); g.font = `700 ${c.open ? 14 : 13}px ${FONT}`; const up = Math.round((c.pull.homes + c.pull.jobs) * 50), won = gains?.get(c.name), more = won ? won.homes + won.jobs : 0, soon = !c.open && this.sim.time / CFG.day >= this.sim.demand.openDay(c) - CFG.region.notice, s = !c.open ? soon ? tx(`${c.name} soon`) : tx(c.name) : ui.layer === 'growth' ? `${tx(c.name)} +${more}${up ? ` (${tx('metro')} +${up}%)` : ''}` : tx(both(c)), w = c.town && !c.open && !soon ? 0 : g.measureText(s).width, [ax, ay] = this.toScreen(A.x0, A.y0), [bx, by] = this.toScreen(A.x1, A.y1);
      if (!w || x - w / 2 < ax || x + w / 2 > bx || y - 20 < ay || y + 20 > by || (ui.layer !== 'growth' && [...named].some(o => o.name === c.name && near(o, c)))) continue;       // off the map, or already named by its station
      for (const dy of [-46, 34, -66, 54]) if (y + dy > ay + 4 && y + dy + 20 < by && free(x, y + dy, w, 17)) { text(s, x, y + dy, c.open ? '#51616c' : soon ? '#6d7c86' : '#adb8be'); break; }
    }
  }
}
