// Every price, rate and limit in one place. Distances in km, times in seconds of game time at 1x speed.
export const CFG = {
  day: 30,                       // seconds per game day
  weekDays: 7,
  step: 0.1,                     // simulation step

  money: { start: 62, grant: 22, fare: 0.015, full: 150, gone: 600, floor: 4,      // the weekly grant shrinks between `full` and `gone` residents, down to `floor`
    thin: { from: 600, power: 0.3 } },      // a bigger city costs more to run: beyond `from` residents, each fare and each piece of land value pays (from / residents) ^ power

  cost: {
    flat: 1, river: 6, riverFixed: 5, hill: 5, hillFixed: 4,
    station: 3, stationHill: 6,
    old: 1, stationOld: 6,       // protected old city (Beijing): extra per km for running deep, never refunded; price of a station
    line: 5, lineStep: 3, lineMany: 12, lineRise: 2,        // first line 5, then 8, 11, ... 38; after 12 lines the price climbs ever faster: 43, 52, 65, 82, ...
    branch: 3,                   // fee for a branch: same line and trains, another end station
  },
  refund: 0.5,                   // flat track, stations, trains. Crossings return nothing.
  minCrossing: 0.12,             // shorter clips of river or hill are ignored

  station: {
    minGap: 0.8, walk: 1.5, capacity: 30, perExtraLine: 10, extraLines: 2,     // waiting room: basic station, and per extra line for the first two
    snap: 0.35,                  // a station placed this close to a line joins it
    floor: { cost: [6, 10, 16], room: [18, 8, 4] },     // extra underground floors: each adds less waiting room than the last
    platforms: { cost: [4, 5, 6, 8, 10, 13, 16, 20], max: 3, speed: 1, share: 0.35, room: [6, 4, 2] },   // max is per floor, each with two tracks, one per direction. cost: each extra one at a station costs more than the last. room: waiting space from the station's first extra ones. Each extra one adds 100% boarding speed; each line beyond the platforms on its floor slows boarding by 35%
    length: { cars: 3, cost: [1.5, 2.5], room: [3, 3] },     // platforms of a new station take trains of `cars` cars; each step is one car more. Cars that don't fit where a train stops stay empty
  },
  // Malls at big stations. Each step needs a station of at least this size. The shops draw trips to the neighbourhood next to the
  // station, and each shopper who gets off here pays `rent` fares. `trips`: how much likelier each step makes a trip to any shops, up to `most`.
  mall: { needs: ['hub', 'interchange', 'grand'], cost: [18, 30, 45], shops: 60, rent: 3, trips: 0.05, most: 0.25 },
  feeder: {                      // connector buses: people beyond walking range can reach the station
    cost: 4, weekly: 1.5, max: 3, reach: 2.7,     // price and weekly fee per bus; km
    seats: 30, pace: 1.7, wait: 1.2,              // trips per bus per day; seconds per km; average wait
  },
  segmentLines: 4,               // lines that can share one piece of track
  maxEnds: 3, maxExtras: 5,        // maxEnds: end stations on each side of a line. maxExtras: services besides the main one

  train: { keep: 0.75, keepEnd: 1, speed: 1.6, dwell: 0.5, perPassenger: 0.05, startCars: 2, turn: 1.0, behind: 0.15, moveDelay: 30, minGap: 4 },     // keep, keepEnd: part of the even gap a train waits for at stops and at the ends of a line. minGap: signalling limit, seconds between trains. behind: km a faster train keeps to the one it is stuck behind
  // Track is built once and any line can run on it, but each piece only takes so many trains, counted over all its lines.
  // Levels: closer signals twice, then a second track (which costs as much as the first). `limit`: capacity at each level.
  track: { limit: [1, 1.25, 1.55], signals: [3, 6], pairs: 2, near: 1.15, detour: 1.4, most: 1.8 },     // limit: with trains closer together, per pair of tracks; a second pair costs the full price again. a new line follows existing track that is at most `near` times as long as direct track, or `detour` times if that avoids a crossing; the player can choose it up to `most`
  walkPace: 2.2,                 // seconds per km on foot
  walkTrip: 1.3,                 // trips shorter than this are simply walked
  transfer: 0.5,                 // extra seconds a transfer feels like, on top of the walk
  change: { same: 0.6, stairs: 0.9, perFloor: 0.3 },     // seconds to change trains: across one floor, or by stairs plus each floor climbed
  // How passengers choose between stations and lines. Times are seconds as they feel, including walking and waiting.
  choice: { spread: 1.6,         // how far apart two options must be before nearly everyone takes the better one
    look: 8,                     // options worse than the best by more than this are ignored
    every: 0.25, ease: 0.5,      // days between looks at the crowding; how fast opinions change
    crush: 0.8, from: 0.4 },     // a full train feels this much slower; fullness where that starts
  busPace: 3.2,                  // seconds per km, used when no metro route exists

  tile: { size: 1.25, stranded: 5, buses: 2, inbound: 6, inboundBuses: 1 },
  // stranded: residents with no metro at home. inbound: workers who cannot reach the jobs here. Buses carry a few per day.

  crowd: {
    limit: 30, recover: 0.5,     // seconds over the limit before the run ends; how fast that recovers
    pace: [0.5, 1, 1.5],         // how fast a station's countdown runs when just over its limit, at 1.5 times, and at double or more
    graceDays: 10,               // no neighbourhood countdown in the first days
  },

  projects: {                    // announced city projects, see projects.js
    on: 1, first: 5, every: 3, jitter: 0.5,       // opening weeks
    rest: 7,                     // quiet days after a project is dealt with before the next is announced
    notice: 14, ramp: 14,        // days from announcement to opening, and from opening to full size
    coaches: 21,                 // days after opening that city coaches carry people from a site without metro
    bonus: 15,                   // paid if a running station serves the site on opening day
    jobs: 0.14, jobRange: [14, 60], visitors: 0.1, visitorRange: [16, 60],     // size, as a share of the city's residents when announced
    radius: 0.9, stay: 0.22, reach: 12,           // km; days a visitor stays; km over which visitors' interest fades
    hall: 0.35, taxis: 0.2,      // of a day's visitors: how many more can wait at the site, and how many leave by taxi
  },
  demand: {
    festival: 0.32,              // share of workers who go out in the evening during a festival
    tau: 11,                     // gravity decay, seconds of travel time
    reconsider: 0.06,            // share of residents who rethink their workplace each week
    morning: [0.08, 0.34], evening: [0.48, 0.72],
    eveningShop: 0.14, weekendTrip: 0.45,
  },
  // Metro-led growth. Pull = how much better the metro makes a place's reach to jobs (for homes) or residents (for jobs)
  // than buses alone. It adds up to `cap` to a district's normal growth, never takes any away, and pays land value.
  pull: { cap: 0.4, full: 0.3, lag: 14,           // extra growth at most; log gain in reach that earns all of it; days to respond
    calm: [0.7, 1.1],                             // station crowding (peak / capacity) where the pull starts to fade, and is gone
    open: { homes: 1.6, jobs: 1, full: 24 },      // on served land outside every district: new homes and jobs a week per neighbourhood at full pull; size at which that stops
    land: 1.5 },                                  // money per extra home or job
  lake: { span: 4, fill: 0.1 },      // people walk round a lake up to `span` km across; water that fills less of its span squared than `fill` is a river
  region: { margin: 2.6, notice: 11, ease: 3, lead: 6, clear: 1.5 },      // lead: days before a project is announced that the map starts to widen; clear: km always shown around one
    // km shown around open districts; days before opening that the map starts to widen; days it takes
  // Which districts open, see plan.js: pull of nearer ones (km); weeks of randomness; share of projects that jump over the border;
  // how far from the city a project can be (km, at first and per week after); a site this close to a district belongs to it.
  // span: most km between one project and the next, if any site allows it, and how much more each week. close: km over which a site's odds fade with distance from the previous project
  unlock: { fade: 2.5, jitter: 0.3, leap: 0.8, close: 8, span: 10, wider: 1, reach: 8.5, perWeek: 1.2, around: 3.5, sites: 0.55,      // the last: share of possible sites that exist in a run
    town: { r: 1.4, homes: 10, jobs: 3, shops: 1, growH: 4, growJ: 1.5 } },      // the new district around a project that has none nearby
  // New towns late in a run, at real places: days of notice; km from every other district (least) and from the built-up city (most);
  // least dry neighbourhoods; share of the late pick-up in growth that each one takes from the older districts, and all of them together.
  // surplus: weeks of income in hand at which towns start to come faster, and at which they come every `fastest` days.
  newTown: { surplus: [1, 3], fastest: 3, notice: 13, apart: 3.2, reach: 7, spots: 5, takes: 0.12, most: 0.5,
    town: { r: 1.4, homes: 12, jobs: 8, shops: 2, growH: 6, growJ: 4 } },
  growth: { stretch: 1.6,         // multiplies every district's opening week
    settle: 16,           // days for a new district's first homes and jobs to appear
    ramp: 0.68, accel: 0.05,     // multiplies every centre's weekly growth; extra per week
    again: 12, surge: 0,         // from week `again`, growth picks up by `surge` more each week
    towns: 0,             // days between new towns once the districts run out (0: none)
    boost: 0, fade: 1, late: 0 },      // extra growth at the start, and the weeks it takes to fade; how much further apart later districts open
  // How fast a new game starts. 'steady' is everything above; 'fast' replaces these: a busy first month that then levels off.
  paces: { steady: {}, fast: { growth: { stretch: 0.85, late: 0.5, settle: 12, accel: 0.03, boost: 3, fade: 4, surge: 0.2, towns: 6 }, projects: { first: 3.5, every: 2.7 }, pull: { land: 1 }, income: 1.1 },
    // What new 'fast' games use since the difficulty was tuned with the strong player; 'fast' stays for games saved before.
    busy: { growth: { stretch: 0.85, late: 0.5, settle: 12, accel: 0.03, boost: 5, fade: 6, surge: 0.7, towns: 6 }, projects: { first: 3.5, every: 2.7 }, pull: { land: 1 }, income: 0.85 } },
};
export const paced = (pace, part) => ({ ...CFG[part], ...CFG.paces[pace]?.[part] });
// Kinds of track. Trains only run on their own kind; `rate` multiplies the price, crossings included.
export const TRACKS = {
  light: { name: 'Light', rate: 0.7, trains: ['light'], note: 'Cheap, for quiet areas' },
  metro: { name: 'Metro', rate: 1, trains: ['standard', 'heavy', 'light'], note: 'For the busy core' },
  fast: { name: 'Fast', rate: 1.5, trains: ['express'], note: 'For long distances' },
};
// `slots`: room a train takes on its track (1 unless given); heavy trains need a longer gap behind them.
// `doors`: how many times faster people get on and off. Trains that share the same services run at the speed of the slowest one;
// a service can be given a kind of train of its own, which then keeps its own speed (see Network.pools).
// Extra services a line can run besides its main one. keep: the part of the middle stations a new one stops at (its stops can be changed freely).
export const SERVICES = {
  short: { name: 'Short run', note: 'Turns back early, to serve the busy part more often' },
  rapid: { name: 'Rapid', keep: 0.5, note: 'Stops at about half the stations' },
  limited: { name: 'Limited express', keep: 0.2, note: 'Stops only at the most important stations' },
};
export const TRAINS = {
  light: { name: 'Light', cost: 2.5, car: 1.5, tint: '#7b909d', cap: 6, speed: 1.5, maxCars: 4 },
  standard: { name: 'Standard', cost: 4, car: 2, tint: '#2f5573', cap: 8, speed: 1.6, maxCars: 4 },
  heavy: { name: 'Heavy', cost: 8, car: 3, slots: 1.25, doors: 2, tint: '#17252f', cap: 13, speed: 1.4, maxCars: 5 },
  express: { name: 'Express', cost: 8, car: 3.5, tint: '#f2b705', cap: 7, speed: 2.5, maxCars: 4 },
};
// Station sizes: what a station needs to count as each. Build one outright or upgrade to it, for the same total price.
export const STATIONS = {
  small: { name: 'Small', floors: 0, platforms: 0, note: 'For quiet areas' },
  large: { name: 'Large', floors: 1, platforms: 0, note: 'More waiting room' },
  hub: { name: 'Hub', floors: 1, platforms: 1, note: 'Faster boarding too' },
  interchange: { name: 'Interchange', floors: 2, platforms: 3, note: 'Where several lines meet' },
  grand: { name: 'Grand', floors: 3, platforms: 6, note: 'For the busiest centre' },
};
export const LINE_COLORS = ['#e23d3d', '#1769c2', '#12905a', '#f0a000', '#8b3fb8', '#00a3b4', '#e0568f', '#7a5536', '#5a6ee0', '#7fb51e', '#3f4a52', '#c98bd9', '#8c1d2f', '#5fb7e8', '#b8860b', '#2f6b3c', '#ff7f66', '#4b2e83', '#6fc7a8', '#a8327d', '#9aa52a', '#24507a', '#d2691e', '#8795a1'];

// Playable cities; each has a map in maps/, built by tools/build-map.mjs from tools/cities/.
export const EDITION = 2;      // of the maps; 1 is the smaller set in maps/small/, for games saved on it
export const mapFile = (city, edition) => (edition >= EDITION ? '' : 'small/') + city;
export const CITIES = {
  chongqing: { name: 'Chongqing', zh: '重庆', note: 'Two rivers and steep ridges. Bridges and tunnels decide everything' },
  wuhan: { name: 'Wuhan', zh: '武汉', note: 'Three towns split by the Yangtze and the Han River, with lakes everywhere' },
  shanghai: { name: 'Shanghai', zh: '上海', note: 'A dense, mostly flat city. The Huangpu is the one big obstacle' },
  beijing: { name: 'Beijing', zh: '北京', note: 'Flat, with no big river in the way. Distance and crowds are the challenge' },
  hongkong: { name: 'Hong Kong', zh: '香港', note: 'Harbour, mountains and islands. Hardly any flat land' },
  fuzhou: { name: 'Fuzhou', zh: '福州', note: 'A basin ringed by mountains. The Min River leads to the coast, with Fuqing far to the south' },
  newyork: { name: 'New York', zh: '纽约', note: 'Everyone works in Manhattan, a narrow island between two rivers' },
};
