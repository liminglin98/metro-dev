// Small seeded generator (mulberry32) so that the same seed always gives the same run.
export function makeRng(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  next.range = (lo, hi) => lo + (hi - lo) * next();
  // Index drawn in proportion to weights, or -1 when they are all zero.
  next.pick = weights => {
    let sum = 0; for (const w of weights) sum += w;
    if (!(sum > 0)) return -1;
    let r = next() * sum;
    for (let i = 0; i < weights.length; i++) { r -= weights[i]; if (r < 0) return i; }
    return weights.length - 1;
  };
  next.state = () => a >>> 0;      // makeRng(state) carries on from here
  return next;
}
