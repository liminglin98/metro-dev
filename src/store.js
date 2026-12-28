// Where saved games are kept: on the game computer when tools/serve.py is running, otherwise (a plain web host such as
// GitHub Pages) in the player's own browser. If the game computer just stops answering, saving fails and says so;
// it never switches to the browser part way.
const MAX_AUTO = 5;                                       // autosaves: only the last few games, as in tools/serve.py
let local = null;                                         // null until the first answer
async function inBrowser() {
  if (local === null) {
    const r = await fetch('saves'); if (r.status >= 500) throw new Error(r.status);
    local = !(r.ok && Array.isArray(await r.json().catch(() => null)));
  }
  return local;
}
async function ask(path, options) { const r = await fetch(path, options); if (!r.ok) throw new Error(r.status); return r.json(); }

// The list and the games are stored apart, so showing the list doesn't read every game
let opening = null;
const database = () => opening ??= new Promise((done, fail) => {
  const r = indexedDB.open('metro-dev', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('about', { keyPath: 'id' }); r.result.createObjectStore('state'); };
  r.onsuccess = () => done(r.result); r.onerror = () => fail(r.error);
}).catch(e => { opening = null; throw e; });
async function use(mode, work) {
  const db = await database();
  return new Promise((done, fail) => {
    const t = db.transaction(['about', 'state'], mode), out = {};
    t.oncomplete = () => done(out); t.onerror = t.onabort = () => fail(t.error || new Error('Storage failed'));
    work(t.objectStore('about'), t.objectStore('state'), out);
  });
}
const newest = list => list.sort((a, b) => a.saved < b.saved ? 1 : -1);

export const store = {
  get local() { return local === true; },
  async list() {
    if (!await inBrowser()) return ask('saves');
    return newest((await use('readonly', (about, state, out) => { about.getAll().onsuccess = e => { out.list = e.target.result; }; })).list);
  },
  async open(id) {
    if (!await inBrowser()) return ask('saves/' + id);
    const { about, state } = await use('readonly', (a, s, out) => { a.get(id).onsuccess = e => { out.about = e.target.result; }; s.get(id).onsuccess = e => { out.state = e.target.result; }; });
    if (!about || !state) throw new Error('404'); return { about, state: JSON.parse(state) };
  },
  async put(about, state) {
    const text = JSON.stringify(state);                   // before waiting, while the game is still as it was
    if (!await inBrowser()) return ask('saves', { method: 'POST', body: JSON.stringify(about) + '\n' + text });
    if (!about.auto) navigator.storage?.persist?.().catch(() => {});      // asks the browser not to clear saves to free space
    await use('readwrite', (a, s) => {
      a.put(about); s.put(text, about.id);
      if (about.auto) a.getAll().onsuccess = e => { for (const old of newest(e.target.result.filter(x => x.auto)).slice(MAX_AUTO)) { a.delete(old.id); s.delete(old.id); } };
    });
  },
  async remove(id) {
    if (!await inBrowser()) return ask('saves/' + id, { method: 'DELETE' });
    await use('readwrite', (a, s) => { a.delete(id); s.delete(id); });
  },
};
