// Start page and pause menu: new game, saved games, settings.
import { store } from './store.js';
import { CFG, CITIES } from './config.js';
import { LANGS, isZh } from './i18n.js';
import { btn, el } from './ui.js';
import { MAX_TWISTS, TWISTS, pickTwists } from './deals.js';

const KEY = 'metro-dev-settings';
export function readSettings() {
  let saved = {}; try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* first visit */ }
  return { lang: navigator.language?.toLowerCase().startsWith('zh') ? 'zh' : 'en', alarm: false, tips: true, sound: 'on', taught: false, hints: true, seen: [], pace: 'fast', ...saved };
}
export class Menu {
  constructor(game) { this.game = game; this.box = document.getElementById('menu'); this.page = null; this.saves = null; }
  get open() { return !!this.page; }
  show(page = 'main') { this.page = page; this.twists = []; this.lucky = false; this.folded = false; this.sure = null; this.note = ''; this.draw(); if (page === 'load' || (page === 'main' && this.game.home)) this.fetch(); }
  hide() { this.page = null; this.box.hidden = true; }
  back() { if (this.page !== 'main') this.show('main'); else if (!this.game.home) this.game.resume(); }
  async fetch() {
    try { this.saves = await this.game.listSaves(); this.failed = false; } catch { this.saves = []; this.failed = true; }
    if (this.open && this.page !== 'settings') this.draw();
  }
  async openSave(s) { this.note = 'Loading'; this.draw(); try { await this.game.loadGame(s.id); } catch (e) { this.note = `This game could not be opened. ${e.message}`; if (this.open) this.draw(); } }
  draw() {
    const g = this.game, had = this.box.contains(document.activeElement) ? document.activeElement.dataset.k : null; this.box.hidden = false; this.box.className = g.home ? 'home' : 'pause';
    const body = this[this.page]();
    this.box.replaceChildren(el('div', { className: 'sheet' }, ...body, this.note ? el('p', { className: 'note' }, this.note) : null));
    (this.box.querySelector(`[data-k="${had}"]`) || this.box.querySelector('.stops button, .back'))?.focus({ preventScroll: true });
  }
  main() {
    const g = this.game, last = this.saves?.[0], item = (k, name, fn, small) => { const b = btn('', fn); b.dataset.k = k; b.append(el('b', {}, name)); if (small) b.append(el('small', {}, small)); return el('li', {}, b); };
    const fresh = item('new', 'New game', () => this.show('cities')), learn = item('learn', 'Tutorial', () => g.learn(), g.settings.taught || last ? '' : 'New here? Start with this');
    const play = g.home
      ? [last ? item('continue', 'Continue', () => this.openSave(last), el('span', {}, el('span', {}, CITIES[last.city || 'chongqing'].name), ' ', el('span', {}, when(last.day)))) : null, ...(g.settings.taught || last ? [fresh, learn] : [learn, fresh])]
      : [item('resume', 'Resume', () => g.resume()), g.sim.over ? null : item('save', 'Save game', () => this.save())];
    return [el('h1', {}, g.home ? 'Metro Dev' : 'Paused'), g.home ? '' : el('p', { className: 'where' }, when(g.sim.time / CFG.day)),
      el('ul', { className: 'stops' }, ...[...play, item('load', 'Load game', () => this.show('load')), item('settings', 'Settings', () => this.show('settings')), item('help', 'How to play', () => g.ui.intro(() => this.draw(), 'Got it')), g.home ? null : item('quit', 'Quit to start page', () => g.quit())].filter(Boolean))];
  }
  async save() { this.note = 'Saving'; this.draw(); this.note = await this.game.saveGame() ? 'Game saved' : this.game.notSaved; if (this.open) this.draw(); }
  head(title) { const b = btn('Back', () => this.back(), { className: 'back' }); b.dataset.k = 'back'; return el('div', { className: 'head' }, el('h1', {}, title), b); }
  saveRow(s) {
    const go = btn('Load', () => this.openSave(s), { className: 'go' }), sure = this.sure === s.id;
    return el('li', {}, el('div', {}, el('b', {}, el('span', {}, CITIES[s.city || 'chongqing'].name), ' ', el('span', {}, when(s.day)), ' ', s.auto ? el('span', { className: 'tag' }, 'Autosave') : ''), el('small', {}, `${s.residents} residents, ${s.delivered} delivered, budget ${s.money}`), el('small', {}, new Date(s.saved).toLocaleString(isZh() ? 'zh-CN' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }))),
      ...(sure ? [el('span', { className: 'ask' }, 'Delete this save?'), btn('Delete', async () => { this.sure = null; try { await this.game.deleteSave(s.id); } finally { this.fetch(); } }, { className: 'danger' }), btn('Keep', () => { this.sure = null; this.draw(); })] : [go, btn('Delete', () => { this.sure = s.id; this.draw(); })]));
  }
  cities() {
    const g = this.game, start = async id => { this.note = 'Loading'; this.draw(); try { await g.newGame(id, this.lucky ? pickTwists(Math.random) : this.twists); } catch { this.note = 'The map could not be loaded'; if (this.open) this.draw(); } };
    return [this.head('Choose a city'), (() => {
      const names = this.lucky ? 'Surprise me' : this.twists.map(k => TWISTS[k].name).join(', ') || 'none', sum = el('summary', {}, `Twists: ${names}`), d = el('details', { className: 'twist', open: !!this.folded }, sum, el('p', { className: 'hint' }, `Optional. Choose up to ${MAX_TWISTS} before you pick a city, or none for a normal game.`),
      el('div', { className: 'twists' }, ...Object.entries(TWISTS).map(([k, T]) => { const on = this.twists.includes(k), b = btn('', () => { this.lucky = false; this.twists = on ? this.twists.filter(v => v !== k) : [...this.twists, k].slice(-MAX_TWISTS); this.draw(); }, { className: on ? 'on' : '' }); b.dataset.k = 'twist-' + k; b.ariaPressed = String(on); b.append(el('b', {}, T.name), el('small', {}, T.note)); return b; }),
        (() => { const b = btn('', () => { this.lucky = !this.lucky; this.twists = []; this.draw(); }, { className: this.lucky ? 'on' : '' }); b.dataset.k = 'twist-lucky'; b.ariaPressed = String(this.lucky); b.append(el('b', {}, 'Surprise me'), el('small', {}, 'One or two at random')); return b; })())); sum.dataset.k = 'twists'; d.ontoggle = () => { this.folded = d.open; }; return d;
    })(), el('ul', { className: 'rows cities' }, ...Object.entries(CITIES).map(([id, c]) => { const b = btn('', () => start(id)); b.dataset.k = 'city-' + id; b.append(el('b', {}, isZh() ? c.zh : `${c.name} ${c.zh}`), el('small', {}, c.note)); return el('li', {}, b); }))];
  }
  load() {
    const list = this.saves; return [this.head('Load game'), this.failed ? el('p', { className: 'bad' }, store.local ? 'Saved games could not be loaded: this browser does not allow it.' : 'Saved games could not be loaded: the game server did not answer.') : !list ? el('p', {}, 'Loading') : list.length ? el('ul', { className: 'rows saves' }, ...list.map(s => this.saveRow(s))) : el('p', {}, 'No saved games yet.'), el('p', { className: 'hint' }, 'The game saves itself every day while you play. Autosaves are kept for your last 5 games.' + (store.local ? ' Saves are kept in this browser only. Clearing its site data deletes them.' : ''))];
  }
  settings() {
    const g = this.game, S = g.settings, pick = (key, options, also) => el('span', { className: 'pick' }, ...options.map(([v, label]) => { const b = btn(label, () => { g.change(key, v); also?.(v); this.draw(); }, { className: S[key] === v ? 'on' : '' }); b.dataset.k = key + v; b.ariaPressed = String(S[key] === v); return b; }));
    const row = (name, note, control) => el('li', {}, el('div', {}, el('b', {}, name), note ? el('small', {}, note) : null), control), onOff = [[true, 'On'], [false, 'Off']];
    return [this.head('Settings'), el('ul', { className: 'rows' }, row(isZh() ? '语言 Language' : 'Language 语言', '', pick('lang', Object.entries(LANGS))), row('How new games start', 'Fast: the city fills up quickly, then levels off. Steady: slow at first, then faster and faster', pick('pace', [['fast', 'Fast'], ['steady', 'Steady']])), row('Sound effects', '', pick('sound', [['on', 'On'], ['low', 'Quiet'], ['off', 'Off']])), row('Pause when a new place becomes overcrowded', 'Gives you time to react', pick('alarm', onOff)), row('Tips while you play', 'Each one appears once. Press On to see them all again', pick('hints', onOff, v => { if (v) g.change('seen', []); })), row('Show how to play before a new game', '', pick('tips', onOff)))];
  }
}
const when = day => `Week ${Math.floor(day / 7) + 1}, ${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][Math.floor(day) % 7]}`;
