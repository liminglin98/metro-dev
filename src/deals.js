// What makes runs differ: twists, chosen before a game starts, and deals, one of three offered every two weeks.
// Both change prices and rates through `fx`: factors that Sim.tally multiplies together. Keys:
//   cross: bridges and tunnels. station: stations and everything built in them. track: more tracks, closer trains. line: opening a line.
//   train: trains and cars. bus, busfee: feeder buses. fare, land, grow: fares, land value, growth of districts. rush: how fast a crowded place fails.
import { makeRng } from './rng.js';

export const DEAL_DAYS = 14, MAX_TWISTS = 2;
export const TWISTS = {
  cars: { name: 'Car city', note: 'One in four workers drives instead of taking the metro. Fares are 25% higher', fx: { fare: 1.25 }, drive: 0.25 },
  belt: { name: 'Commuter belt', note: 'Homes at the edge, jobs in the middle. Trains cost 20% less', fx: { train: 0.8 }, belt: { near: 6, more: 1.35, less: 0.65 } },
  deep: { name: 'Deep stations', note: 'Stations cost 60% more. Land value pays 50% more', fx: { station: 1.6, land: 1.5 } },
  miners: { name: 'Tunnel builders', note: 'Bridges and tunnels at half price. New lines cost 40% more to open', fx: { cross: 0.5, line: 1.4 } },
  boom: { name: 'Boom town', note: 'Districts grow 25% faster. You start with 40 more', fx: { grow: 1.25 }, money: 40 },
  lean: { name: 'Tight budget', note: 'You start with 25 less. Fares are 5% higher', fx: { fare: 1.05 }, money: -25 },
};
const W2 = 14, W4 = 28;
// kind: every offer has one of each. from: first week it can appear. size(week, last week's income): the {n} in the note. days: how long
// it lasts, or for good. uses: ends early after so many new lines. give: what you get at once.
export const DEALS = {
  heavies: { kind: 'gift', name: 'Used heavy trains', size: w => 1 + Math.floor(w / 6), note: n => `${n} heavy train${n > 1 ? 's' : ''}, free, in your depot`, give: (s, n) => s.gift('heavy', n) },
  trains: { kind: 'gift', name: 'New trains', size: w => 2 + Math.floor(w / 4), note: n => `${n} standard train${n > 1 ? 's' : ''}, free, in your depot`, give: (s, n) => s.gift('standard', n) },
  express: { kind: 'gift', from: 6, name: 'Express trains', size: w => 1 + Math.floor(w / 7), note: n => `${n} express train${n > 1 ? 's' : ''}, free, in your depot. Needs Fast track`, give: (s, n) => s.gift('express', n) },
  cash: { kind: 'gift', name: 'City grant', size: (w, m) => Math.round(Math.max(8, m * 0.3)), note: n => `${n} for your budget now`, give: (s, n) => { s.money += n; } },
  rolling: { kind: 'sale', name: 'Train sale', days: W2, note: () => 'Trains and cars cost 40% less', fx: { train: 0.6 } },
  tunnel: { kind: 'sale', name: 'Tunnel crew', days: W2, note: () => 'Bridges and tunnels at half price', fx: { cross: 0.5 } },
  works: { kind: 'sale', name: 'Station works', days: W2, note: () => 'New stations, floors, platforms and malls at half price', fx: { station: 0.5 } },
  signals: { kind: 'sale', name: 'Track works', days: W2, note: () => 'Extra tracks and closer signals at half price', fx: { track: 0.5 } },
  opening: { kind: 'sale', from: 4, name: 'Free opening', days: W2, uses: 1, note: () => 'Your next new line has no opening fee', fx: { line: 0 } },
  buses: { kind: 'sale', name: 'Bus subsidy', days: W4, note: () => 'Feeder buses at half price, with no weekly fee', fx: { bus: 0.5, busfee: 0 } },
  loan: { kind: 'trade', name: 'City loan', days: W4, size: (w, m) => Math.round(Math.max(20, m * 0.9)), note: n => `${n} now, but fares are 25% lower`, fx: { fare: 0.75 }, give: (s, n) => { s.money += n; } },
  tourists: { kind: 'trade', name: 'Tourist season', days: W4, note: () => 'Fares are 25% higher, but crowded places fail 50% sooner', fx: { fare: 1.25, rush: 1.5 } },
  housing: { kind: 'trade', name: 'Housing push', days: W4, note: () => 'Land value pays 60% more, but districts grow 40% faster', fx: { grow: 1.4, land: 1.6 } },
  flex: { kind: 'trade', name: 'Patient passengers', days: W4, note: () => 'Crowded places hold out twice as long, but fares are 15% lower', fx: { rush: 0.5, fare: 0.85 } },
  railcity: { kind: 'trade', from: 3, name: 'Train maker', note: () => 'Trains and cars cost 25% less, but stations cost 40% more', fx: { train: 0.75, station: 1.4 } },
  digcity: { kind: 'trade', from: 3, name: 'Tunnel company', note: () => 'Bridges and tunnels cost 40% less, but new lines cost 30% more to open', fx: { cross: 0.6, line: 1.3 } },
  webcity: { kind: 'trade', from: 3, name: 'Many small lines', note: () => 'New lines cost half as much to open, but trains cost 20% more', fx: { line: 0.5, train: 1.2 } },
};
export const KINDS = { gift: 'Gift', sale: 'Sale', trade: 'Trade-off' };

// The offer of a given day: one deal of each kind, none that still runs or was offered last time. It depends only on the seed and the
// day, and uses dice of its own, so that taking deals doesn't change what else happens in the city.
export function offer(sim, day) {
  const rng = makeRng((sim.seed ^ Math.imul(day + 1, 0x9e3779b1)) >>> 0), week = Math.floor(day / 7), last = sim.history.at(-1), income = last ? last.fares + last.land + last.grant + (last.rent || 0) : 0, had = new Set([...(sim.offered || []), ...(sim.boons || []).map(b => b.id)]);
  return Object.keys(KINDS).map(kind => { const list = Object.keys(DEALS).filter(k => DEALS[k].kind === kind && (DEALS[k].from || 0) <= week && !had.has(k)), roll = rng(), id = list[Math.floor(roll * list.length)]; return { id, n: DEALS[id].size?.(week, income) ?? 0 }; });
}
export const pickTwists = rng => { const all = Object.keys(TWISTS), out = []; for (let n = rng() < 0.5 ? 1 : 2; n > 0; n--) out.push(all.splice(Math.floor(rng() * all.length), 1)[0]); return out; };
