// Terrain lookups and the split of a track into flat, river and mountain lengths.
import { CFG } from './config.js';

export class Terrain {
  constructor(map) {
    this.map = map; this.w = map.width; this.h = map.height; this.cell = map.cell; this.cols = map.cols; this.rows = map.rows;
    this.grid = new Uint8Array(map.cols * map.rows);
    map.terrain.forEach((row, j) => {
      let i = 0;
      for (const [, n, ch] of row.matchAll(/(\d+)(\D)/g)) { this.grid.fill(ch === '~' ? 1 : ch === '^' ? 2 : 0, j * map.cols + i, j * map.cols + i + +n); i += +n; }
    });
  }
  inside(x, y) { return x >= 0 && y >= 0 && x < this.w && y < this.h; }
  at(x, y) {                     // 0 flat, 1 river, 2 mountain
    if (!this.inside(x, y)) return 0;
    return this.grid[Math.floor(y / this.cell) * this.cols + Math.floor(x / this.cell)];
  }
  // Splits a polyline into runs: [{type, from, to}] with distances along the line.
  runs(points, at = (x, y) => this.at(x, y)) {
    const out = []; let base = 0;
    const push = (type, a, b) => { const l = out[out.length - 1]; if (l && l.type === type) l.to = b; else out.push({ type, from: a, to: b }); };
    for (let k = 0; k + 1 < points.length; k++) {
      const [ax, ay] = points[k], [bx, by] = points[k + 1], len = Math.hypot(bx - ax, by - ay), n = Math.max(1, Math.ceil(len / 0.04));
      for (let i = 0; i < n; i++) { const t = (i + 0.5) / n; push(at(ax + (bx - ax) * t, ay + (by - ay) * t), base + len * i / n, base + len * (i + 1) / n); }
      base += len;
    }
    for (const r of out) if (r.type && r.to - r.from < CFG.minCrossing) r.type = 0;   // ignore clipped corners
    return out.reduce((m, r) => { const l = m[m.length - 1]; if (l && l.type === r.type) l.to = r.to; else m.push({ ...r }); return m; }, []);
  }
  // Price of a track along a polyline, with the parts listed separately.
  inOld(x, y) {                  // inside the protected old city
    const R = this.map.old; let on = false; if (R) for (let i = 0, j = R.length - 1; i < R.length; j = i++) if ((R[i][1] > y) !== (R[j][1] > y) && x < R[i][0] + (y - R[i][1]) / (R[j][1] - R[i][1]) * (R[j][0] - R[i][0])) on = !on;
    return on;
  }
  oldLength(points) { let d = 0; if (this.map.old) for (let k = 0; k + 1 < points.length; k++) { const [a, b] = points[k], [c, e] = points[k + 1], len = Math.hypot(c - a, e - b), n = Math.max(1, Math.ceil(len / 0.05)); for (let i = 0; i < n; i++) if (this.inOld(a + (c - a) * (i + 0.5) / n, b + (e - b) * (i + 0.5) / n)) d += len / n; } return d; }
  price(points) {
    const c = CFG.cost, p = { length: 0, flat: 0, river: 0, hill: 0, rivers: 0, hills: 0, flatCost: 0, riverCost: 0, hillCost: 0, old: this.oldLength(points), oldCost: 0 };
    for (const r of this.runs(points)) {
      const d = r.to - r.from; p.length += d;
      if (r.type === 1) { p.river += d; p.rivers++; } else if (r.type === 2) { p.hill += d; p.hills++; } else p.flat += d;
    }
    p.flatCost = p.flat * c.flat; p.riverCost = p.river * c.river + p.rivers * c.riverFixed; p.hillCost = p.hill * c.hill + p.hills * c.hillFixed;
    p.oldCost = p.old * c.old; p.total = p.flatCost + p.riverCost + p.hillCost + p.oldCost;
    return p;
  }
  // Small lakes: people walk round them. Rivers are long and thin or leave the map, so they don't count, and neither do big lakes.
  get ponds() {
    if (this.pondCells) return this.pondCells; const W = this.cols, H = this.rows, seen = new Uint8Array(W * H), out = this.pondCells = new Uint8Array(W * H), L = CFG.lake;
    for (let s = 0; s < W * H; s++) {
      if (this.grid[s] !== 1 || seen[s]) continue; const q = [s]; seen[s] = 1; let x0 = W, x1 = 0, y0 = H, y1 = 0;
      for (let k = 0; k < q.length; k++) { const c = q[k], x = c % W, y = Math.floor(c / W); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); for (const n of [x ? c - 1 : -1, x < W - 1 ? c + 1 : -1, c - W, c + W]) if (n >= 0 && n < W * H && this.grid[n] === 1 && !seen[n]) { seen[n] = 1; q.push(n); } }
      const span = Math.hypot(x1 - x0 + 1, y1 - y0 + 1); if (x0 > 0 && y0 > 0 && x1 < W - 1 && y1 < H - 1 && span * this.cell <= L.span && q.length / span ** 2 >= L.fill) for (const c of q) out[c] = 1;
    }
    return out;
  }
  blocked(ax, ay, bx, by) {      // on foot, rivers and ridges cannot be crossed
    const at = (x, y) => this.inside(x, y) && this.ponds[Math.floor(y / this.cell) * this.cols + Math.floor(x / this.cell)] ? 0 : this.at(x, y);
    return this.runs([[ax, ay], [bx, by]], at).some(r => r.type !== 0 && r.to - r.from > 0.2);
  }
}

// Metro-map style path: one diagonal and one straight part. Returns both bends.
export function bends(ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, d = Math.min(Math.abs(dx), Math.abs(dy)), sx = Math.sign(dx), sy = Math.sign(dy);
  if (d < 0.05 || Math.abs(Math.abs(dx) - Math.abs(dy)) < 0.05) return [[[ax, ay], [bx, by]]];
  return [[[ax, ay], [ax + sx * d, ay + sy * d], [bx, by]], [[ax, ay], [bx - sx * d, by - sy * d], [bx, by]]];
}
// Other shapes to try when both bends hit water or a ridge: { path, ugly: how much it must save to be worth it, round }.
// Straight; a 45-degree part in the middle; or (round) one gentle free bend, only for getting round an obstacle entirely.
export function detours(ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, d = Math.min(Math.abs(dx), Math.abs(dy)), sx = Math.sign(dx), sy = Math.sign(dy), len = Math.hypot(dx, dy), out = [{ path: [[ax, ay], [bx, by]], ugly: 1 }];
  const rx = dx - sx * d, ry = dy - sy * d;            // what is left after the diagonal
  if (d > 0.1 && Math.hypot(rx, ry) > 0.1) for (const s of [0.25, 0.5, 0.75]) {
    out.push({ path: [[ax, ay], [ax + rx * s, ay + ry * s], [ax + rx * s + sx * d, ay + ry * s + sy * d], [bx, by]], ugly: 1 });
    out.push({ path: [[ax, ay], [ax + sx * d * s, ay + sy * d * s], [ax + sx * d * s + rx, ay + sy * d * s + ry], [bx, by]], ugly: 1 });
  }
  for (const along of [0.3, 0.4, 0.5, 0.6, 0.7]) for (const side of [-0.34, -0.25, -0.17, -0.1, -0.05, 0.05, 0.1, 0.17, 0.25, 0.34]) {
    const path = [[ax, ay], [ax + dx * along - dy * side, ay + dy * along + dx * side], [bx, by]], extra = pathLength(path) / len - 1; if (extra < 0.25) out.push({ path, ugly: 1 + extra * 8, round: true });
  }
  return len < 0.1 ? [] : out;
}
export function pathLength(p) { let s = 0; for (let i = 0; i + 1 < p.length; i++) s += Math.hypot(p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1]); return s; }
export function pointAt(p, dist) {
  for (let i = 0; i + 1 < p.length; i++) {
    const l = Math.hypot(p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1]);
    if (dist <= l || i + 2 === p.length) { const t = l ? Math.min(1, dist / l) : 0; return [p[i][0] + (p[i + 1][0] - p[i][0]) * t, p[i][1] + (p[i + 1][1] - p[i][1]) * t, Math.atan2(p[i + 1][1] - p[i][1], p[i + 1][0] - p[i][0])]; }
    dist -= l;
  }
  return [...p[0], 0];
}
export function cutPath(path, from, to) {   // part of a polyline between two distances
  const out = [pointAt(path, from).slice(0, 2)]; let d = 0;
  for (let i = 1; i < path.length - 1; i++) { d += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]); if (d > from && d < to) out.push(path[i]); }
  out.push(pointAt(path, to).slice(0, 2)); return out;
}
export function nearestOnPath(path, x, y) {   // { d: distance away, along: distance along the path, x, y }
  let best = { d: Infinity }, base = 0;
  for (let i = 0; i + 1 < path.length; i++) {
    const [ax, ay] = path[i], dx = path[i + 1][0] - ax, dy = path[i + 1][1] - ay, l = Math.hypot(dx, dy), t = l ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (l * l))) : 0;
    const px = ax + dx * t, py = ay + dy * t, d = Math.hypot(px - x, py - y); if (d < best.d) best = { d, along: base + l * t, x: px, y: py };
    base += l;
  }
  return best;
}
