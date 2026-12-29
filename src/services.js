// The Services page: which trains a line runs (local, rapid, short run ...) and where each of them stops.
// Stations go down the side, services across, as on the stopping charts in Japanese stations.
import { CFG, SERVICES, TRACKS, TRAINS } from './config.js';
import { btn, el } from './ui.js';

const hours = v => (v / CFG.day * 24).toFixed(1), mainName = R => R.label || 'Local';
const all = (net, R) => [R, ...net.extras(R)];
const every = (net, o) => { const h = o.own ? net.headway(o) : 1 / net.base(o).reduce((m, b) => m + net.fleet(o).rate.get(b.id), 0); return Number.isFinite(h) ? `every ${hours(h)} h` : null; };
const ride = (net, o) => { const s = o.loop ? [...o.stops, o.stops[0]] : o.stops; return s.slice(1).reduce((t, v, i) => t + net.rideTime(s[i], v, net.lineSpeed(o), net.calls(o, v), o.kind), 0); };      // seconds from one end to the other, or once round
const reach = (net, o) => o.loop ? 'All the way round' : `${net.stations.get(o.stops[0]).name} – ${net.stations.get(o.stops.at(-1)).name}`;

// Every station of the line in travel order: up to where branches join, then the shared part, then the branches one by one
function order(net, R) {
  const { edges, into, nodes } = net.tree(R), open = new Map([...nodes].map(v => [v, edges.filter(e => e[1] === v).length])), todo = [...nodes].filter(v => !into.has(v)), out = [];
  while (todo.length) { const v = todo.pop(); out.push(v); for (const [a, b] of edges) if (a === v) { open.set(b, open.get(b) - 1); if (!open.get(b)) todo.push(b); } }
  const by = (k, v) => { const m = new Map(); for (const e of edges) m.set(e[k], [...(m.get(e[k]) || []), e[v]]); return m; };
  return { list: out, before: by(1, 0), after: by(0, 1) };
}

// Short version for the line panel
export function serviceList(ui, l) {
  const g = ui.game, net = g.sim.net; if (l.stops.length < 2) return null; const extra = net.extras(l);
  return el('div', { className: 'services' }, el('h3', {}, 'Services'), extra.length ? el('ul', {}, ...all(net, l).map(o => { const often = every(net, o); return el('li', {}, el('b', {}, o.own ? o.label : mainName(o)), el('span', {}, o.own ? reach(net, o) : 'Whole line'), el('small', { className: often ? '' : 'bad' }, often || 'No trains')); }))
    : el('p', { className: 'hint' }, 'All trains do the same trip. Add short runs for the busy part, or rapids that skip small stations.'), btn(extra.length ? 'Edit services' : 'Add short runs and rapids', () => ui.openServices(l.root), { className: 'ask' }));
}

export function servicesPage(ui) {
  const g = ui.game, { sim } = g, net = sim.net, R = net.lines.get(ui.serviceLine), box = document.getElementById('services'); if (!R) ui.serviceLine = null;
  box.hidden = ui.serviceLine == null; if (box.hidden) { ui.sig.services = null; return; }
  const F = net.fleet(R), extra = net.extras(R), rows = order(net, R), nm = i => net.stations.get(i).name;
  ui.once('services', [R.id, R.color, R.name, net.version, sim.day].join(), () => {
    const list = all(net, R), covered = new Set(net.family(R).flatMap(o => net.called(o))), riders = i => { const s = net.stations.get(i), a = [...s.onLog, ...s.offLog]; return a.length ? Math.round(a.reduce((m, v) => m + v, 0) / s.onLog.length) : 0; };
    const num = el('span', { className: 'bullet big' }, String(R.num)); num.style.background = R.color;
    const name = o => { const i = el('input', { value: '', maxLength: 18, ariaLabel: 'Service name', title: 'Click to rename' }); i.value = ui.word(o.own ? o.label : mainName(o)); const old = i.value; i.onchange = () => { const v = i.value.trim(); if (v && v !== old) o.label = v; else i.value = old; i.blur(); ui.sig.services = ui.sig.panel = null; }; i.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') i.blur(); }; return i; };
    const kinds = TRACKS[R.kind].trains, pick = o => {      // the kind of train this service runs with
      const s = el('select', { ariaLabel: `Trains for ${ui.word(o.own ? o.label : mainName(o))}`, title: 'Which trains run this service' }, el('option', { value: '' }, 'Any train'), ...kinds.map(k => el('option', { value: k }, TRAINS[k].name))); s.value = o.train || ''; s.onchange = () => g.act(sim.setTrain(o.id, s.value || null)); return s;
    }, taking = o => o.train && !F.trains.some(t => t.type === o.train);
    const head = o => {
      const often = every(net, o), w = o.own ? o.weight : o.main || 1, many = net.base(R).length > 1 && !o.own;
      return el('th', { scope: 'col' }, name(o), el('small', {}, many ? 'All branches' : reach(net, o)), el('small', { className: often ? '' : 'bad' }, often || (F.trains.length ? 'Needs one more train' : 'No trains')), many ? null : el('small', {}, o.loop ? `${hours(ride(net, o))} h once round` : `${hours(ride(net, o))} h end to end`),
        list.length > 1 && kinds.length > 1 ? pick(o) : null, list.length > 1 && taking(o) ? el('small', { className: 'bad' }, `Buy a ${TRAINS[o.train].name.toLowerCase()} train for it`) : null,
        list.length > 1 && net.pool(o).kin.every(v => v === o || !v.own && !o.own) ? el('small', {}, `Trains of its own: ${net.pool(o).trains.length}`) : list.length > 1 ? el('span', { className: 'share', title: 'How often it runs compared with the other services' }, btn('−', () => g.act(sim.setWeight(o.id, w - 1)), { disabled: w < 2, ariaLabel: 'Run it less often' }), el('b', {}, `${w}×`), btn('+', () => g.act(sim.setWeight(o.id, w + 1)), { disabled: w > 8, ariaLabel: 'Run it more often' })) : null,
        o.own ? btn('Remove', () => g.act(sim.removeService(o.id)), { className: 'drop' }) : null);
    };
    const cell = (o, i) => {
      const on = (a, b) => !o.own || Math.abs(o.stops.indexOf(a) - o.stops.indexOf(b)) === 1 && o.stops.includes(a) && o.stops.includes(b) || o.loop, wraps = R.loop && (!o.own || o.loop || o.stops.some((v, k) => k && v === R.stops[0] && o.stops[k - 1] === R.stops.at(-1))), runs = o.own ? o.stops.includes(i) : true, stops = runs && net.calls(o, i), end = o.loop && i === R.stops[0] || !o.own && net.isEnd(o, i);
      const from = (rows.before.get(i) || []).some(a => on(a, i)) || wraps && i === R.stops[0], to = (rows.after.get(i) || []).some(b => on(i, b)) || wraps && i === R.stops.at(-1), called = o.own ? net.called(o) : [];
      const state = end ? R.loop ? 'Always stops where the ring starts' : 'Always stops at the end of the line' : stops ? 'Stops' : runs ? 'Passes' : 'Does not go here', b = btn('', () => g.act(!o.own ? sim.setStop(o.id, i, !stops) : stops ? sim.setService(o.id, called.filter(v => v !== i)) : sim.setService(o.id, [...called, i], i)), { className: 'stop' + (stops ? ' on' : runs ? ' pass' : '') + (from ? ' up' : '') + (to ? ' down' : ''), disabled: end, title: state });
      b.setAttribute('aria-label', `${ui.word(nm(i))}, ${ui.word(o.own ? o.label : mainName(o))}: ${ui.word(state)}`); b.setAttribute('aria-pressed', String(stops)); b.append(el('i')); return el('td', {}, b);
    };
    const line = (i, k) => {
      const x = net.linesAt(i).filter(o => o.root !== R.id).map(o => { const d = el('span', { className: 'bullet tiny', title: o.name }, String(o.num)); d.style.background = o.color; return d; });
      const row = el('tr', {}, el('th', { scope: 'row' }, el('span', {}, nm(i), ...x), el('small', { className: covered.has(i) ? '' : 'bad' }, covered.has(i) ? `${riders(i)} riders a day` : 'No train of this line stops here'), list.length > 1 && !net.isEnd(R, i) && net.canPass(i, R) ? el('small', {}, 'Trains can overtake here') : null, list.length > 1 && (R.waited?.[i] || 0) / CFG.day * 24 >= 1 && !net.canPass(i, R) ? el('small', { className: 'bad' }, `Lost behind slower trains: ${hours(R.waited[i])} h a day`) : null), ...list.map(o => cell(o, i))); const prev = rows.before.get(i); if (!k || prev?.includes(rows.list[k - 1])) return [row];
      return [el('tr', { className: 'branch' }, el('th', {}, el('small', {}, prev ? `Branch from ${nm(prev[0])}` : 'Another end')), ...list.map(() => el('td'))), row];
    };
    const table = el('table', {}, el('thead', {}, el('tr', {}, el('td'), ...list.map(head))), el('tbody', {}, ...rows.list.flatMap(line))); table.style.setProperty('--track', R.color);
    const full = extra.length >= CFG.maxExtras, tiny = R.stops.length < (R.loop ? 4 : 3);
    return [el('div', { className: 'head' }, num, el('h2', {}, 'Services'), el('span', {}, R.name), btn('✕', () => ui.openServices(null), { className: 'x', ariaLabel: 'Close' })),
      el('div', { className: 'add' }, ...Object.entries(SERVICES).map(([k, T]) => { const b = btn('', () => { const stops = sim.suggest(R.id, k); if (stops) g.act(sim.addService(R.id, k, stops)); }, { disabled: full || tiny }); b.dataset.service = k; b.append(el('b', {}, '+ ', el('span', {}, T.name)), el('small', {}, T.note)); return b; })),
      el('p', { className: 'hint' }, tiny ? R.loop ? 'A ring needs at least four stations for more services.' : 'A line needs at least three stations for more services.' : full ? `No more than ${CFG.maxExtras} extra services on a line.` : 'Click a circle to stop there or pass. A service runs from its first stop to its last, so to make it longer or shorter, add or remove stops at its ends.'),
      R.loop ? el('p', { className: 'hint' }, 'This line is a ring: its last station connects back to the first. Rapids run all the way round, and short runs go back and forth along a part of it.') : null,
      list.length > 1 ? el('p', { className: 'hint' }, `The line's trains are shared between services. Trains now: ${F.trains.length}. 2× runs twice as often as 1×. ${kinds.length > 1 ? 'Give a service its own kind of train, such as heavy trains for the local: those trains then stay on it and keep their own speed.' : 'All of them run at the speed of the slowest train.'}`) : null,
      list.length > 1 ? el('p', { className: 'hint' }, 'A rapid can only pass a slower train at a station with a spare platform, or where the track has a second pair.') : null,
      el('div', { className: 'chart' }, table)].filter(Boolean);
  });
}
