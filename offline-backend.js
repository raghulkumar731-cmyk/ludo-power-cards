/* Ludo: Power Cards — offline backend.
   Everything is stored on the device in IndexedDB. No server, no internet.
   Exposes window.LudoDB. All methods return Promises. */
(function () {
  'use strict';

  const DB_NAME = 'ludo-offline-backend';
  const DB_VERSION = 1;
  const MATCH_LIMIT = 20;

  const FIXED_ACHIEVEMENTS = [
    { id: 'first_win',   title: 'First Victory',  desc: 'Win your first match.' },
    { id: 'win_10',      title: 'Ten Wins',       desc: 'Win 10 matches.' },
    { id: 'play_25',     title: 'Regular',        desc: 'Play 25 matches.' },
    { id: 'first_card',  title: 'Card Maker',     desc: 'Create your first card.' },
    { id: 'cards_5',     title: 'Collector',      desc: 'Create 5 cards.' }
  ];

  const memory = {};           // fallback when IndexedDB is unavailable
  let db = null;

  function openDb() {
    return new Promise((resolve) => {
      if (!('indexedDB' in self)) return resolve(null);
      let req;
      try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { return resolve(null); }
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('profile'))      d.createObjectStore('profile', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('settings'))     d.createObjectStore('settings', { keyPath: 'key' });
        if (!d.objectStoreNames.contains('cards')) {
          const s = d.createObjectStore('cards', { keyPath: 'id' });
          s.createIndex('createdAt', 'createdAt');
        }
        if (!d.objectStoreNames.contains('matches')) {
          const s = d.createObjectStore('matches', { keyPath: 'id' });
          s.createIndex('playedAt', 'playedAt');
        }
        if (!d.objectStoreNames.contains('achievements')) {
          const s = d.createObjectStore('achievements', { keyPath: 'id' });
          s.createIndex('custom', 'custom');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });
  }

  function tx(store, mode, fn) {
    if (!db) return fallback(store, mode, fn);
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      const s = t.objectStore(store);
      let out;
      try { out = fn(s); } catch (e) { reject(e); return; }
      t.oncomplete = () => resolve(out && out.result !== undefined ? out.result : out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }

  // In-memory fallback so the game still works if IndexedDB is blocked
  function fallback(store, mode, fn) {
    const bucket = memory[store] || (memory[store] = new Map());
    const fake = {
      get: (k) => ({ result: bucket.get(k) }),
      put: (v) => { bucket.set(v[keyOf(store)], v); return { result: v[keyOf(store)] }; },
      delete: (k) => { bucket.delete(k); return {}; },
      getAll: () => ({ result: [...bucket.values()] }),
      clear: () => { bucket.clear(); return {}; }
    };
    return Promise.resolve(fn(fake));
  }
  function keyOf(store) { return store === 'settings' ? 'key' : 'id'; }

  const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

  async function init() {
    db = await openDb();
    if (!db) console.warn('LudoDB: IndexedDB unavailable, using temporary memory storage.');
    const have = await getAll('achievements').catch(() => []);
    const ids = new Set(have.map(a => a.id));
    for (const a of FIXED_ACHIEVEMENTS) {
      if (!ids.has(a.id)) await tx('achievements', 'readwrite', s => s.put({ ...a, custom: false, unlockedAt: null }));
    }
    return true;
  }

  function getAll(store) {
    return tx(store, 'readonly', s => s.getAll());
  }

  /* Profile */
  async function getProfile() {
    const p = await tx('profile', 'readonly', s => s.get('me'));
    return p || { id: 'me', name: 'Player', wins: 0, losses: 0, gems: 0, coins: 0 };
  }
  async function saveProfile(patch) {
    const cur = await getProfile();
    const next = { ...cur, ...patch, id: 'me' };
    await tx('profile', 'readwrite', s => s.put(next));
    return next;
  }

  /* Settings */
  async function getSetting(key, fallbackValue) {
    const row = await tx('settings', 'readonly', s => s.get(key));
    return row ? row.value : fallbackValue;
  }
  async function setSetting(key, value) {
    await tx('settings', 'readwrite', s => s.put({ key, value }));
    return value;
  }

  /* Cards */
  async function addCard(card) {
    const row = { ...card, id: card.id || 'card_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7), createdAt: Date.now() };
    await tx('cards', 'readwrite', s => s.put(row));
    await unlockIfNeeded('first_card');
    const count = (await listCards()).length;
    if (count >= 5) await unlock('cards_5');
    return row;
  }
  async function listCards() {
    const rows = await getAll('cards');
    return rows.sort((a, b) => b.createdAt - a.createdAt);
  }
  async function updateCard(id, patch) {
    const cur = (await listCards()).find(c => c.id === id);
    if (!cur) return null;
    const next = { ...cur, ...patch, id };
    await tx('cards', 'readwrite', s => s.put(next));
    return next;
  }
  async function deleteCard(id) {
    await tx('cards', 'readwrite', s => s.delete(id));
    return true;
  }

  /* Matches: keep only the newest MATCH_LIMIT */
  async function recordMatch(match) {
    const row = { ...match, id: 'match_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), playedAt: Date.now() };
    await tx('matches', 'readwrite', s => s.put(row));
    const all = (await getAll('matches')).sort((a, b) => b.playedAt - a.playedAt);
    for (const old of all.slice(MATCH_LIMIT)) await tx('matches', 'readwrite', s => s.delete(old.id));
    const prof = await getProfile();
    const won = match.won === true;
    await saveProfile({ wins: prof.wins + (won ? 1 : 0), losses: prof.losses + (won ? 0 : 1) });
    const p = await getProfile();
    const total = p.wins + p.losses;
    if (won) await unlock('first_win');
    if (p.wins >= 10) await unlock('win_10');
    if (total >= 25) await unlock('play_25');
    return row;
  }
  async function listMatches() {
    return (await getAll('matches')).sort((a, b) => b.playedAt - a.playedAt);
  }

  /* Achievements: fixed ones plus custom ones the player creates */
  async function listAchievements() {
    const rows = await getAll('achievements');
    return rows.sort((a, b) => Number(a.custom) - Number(b.custom));
  }
  async function unlock(id) {
    const a = (await listAchievements()).find(x => x.id === id);
    if (!a || a.unlockedAt) return false;
    await tx('achievements', 'readwrite', s => s.put({ ...a, unlockedAt: Date.now() }));
    return true;
  }
  async function unlockIfNeeded(id) { return unlock(id); }
  async function addCustomAchievement(title, desc) {
    const row = { id: 'custom_' + Date.now(), title: String(title).slice(0, 40), desc: String(desc || '').slice(0, 160), custom: true, unlockedAt: null };
    await tx('achievements', 'readwrite', s => s.put(row));
    return row;
  }

  window.LudoDB = {
    init, getProfile, saveProfile, getSetting, setSetting,
    addCard, listCards, updateCard, deleteCard,
    recordMatch, listMatches,
    listAchievements, unlock, addCustomAchievement
  };
  window.LudoDBReady = init();
})();
