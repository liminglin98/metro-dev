// Sound effects (files and credits in sounds/). Browsers only allow sound after the first click or key, so nothing loads before.
const VOLUME = { click: 0.25, station: 0.6, line: 0.4, train: 0.3, build: 0.5, remove: 0.3, error: 0.4, crowd: 0.35, week: 0.45, news: 0.6, over: 0.6, step: 0.35 };
const LEVEL = { off: 0, low: 0.4, on: 1 }, GAP = { crowd: 3000, news: 800 };      // least time between two of the same, in ms
const FOR = { buildStation: 'station', buildLine: 'line', rerouteLine: 'line', buyTrain: 'train', deployTrain: 'train', addCar: 'train', takeDeal: 'station', buildMall: 'station', closeMall: 'remove', lengthenStation: 'station', lengthenPlatforms: 'station', removeStation: 'remove', removeLine: 'remove', storeTrain: 'remove', sellStored: 'remove', shortenLine: 'remove' };
export const soundFor = action => FOR[action] || 'build';

export class Sound {
  constructor(level) {
    this.level = level; this.last = {}; this.any = 0; this.played = []; this.files = new Map();
    const wake = () => this.wake(); for (const k of ['pointerup', 'click', 'keydown']) addEventListener(k, wake, { capture: true, passive: true });
    // Every button clicks, unless what it does makes a sound of its own
    addEventListener('click', e => { if (!e.target.closest?.('button')) return; const t = performance.now(); setTimeout(() => { if (this.any < t) this.play('click'); }, 0); }, true);
  }
  wake() {
    if (this.level === 'off') return;
    try {
      if (!this.ctx) { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); for (const k of Object.keys(VOLUME)) fetch(`sounds/${k}.wav`).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }).then(b => this.ctx.decodeAudioData(b)).then(b => this.files.set(k, b)).catch(() => {}); }      // the game works without sound
      if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
    } catch { this.level = 'off'; }
  }
  play(name) {
    const t = performance.now(), file = this.files.get(name); if (!LEVEL[this.level] || document.hidden || t - (this.last[name] ?? -1e9) < (GAP[name] || 60)) return;
    this.last[name] = this.any = t; if (!file || this.ctx.state !== 'running') return;
    const from = this.ctx.createBufferSource(), gain = this.ctx.createGain(); from.buffer = file; gain.gain.value = VOLUME[name] * LEVEL[this.level]; from.connect(gain).connect(this.ctx.destination); from.start();
    this.played.push(name); if (this.played.length > 50) this.played.shift();
  }
}
