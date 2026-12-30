// Opslag via Firebase Realtime Database: alle schermen delen één stand en krijgen wijzigingen live.
// Elke actie is een transactie, zodat twee mensen tegelijk kunnen invoeren zonder elkaar te overschrijven.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getDatabase, ref, onValue, runTransaction } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';
import { FIREBASE_CONFIG } from './config.js';

const SLOT_KEYS = ['p1', 'p2', 'p3', 'pl1', 'pl2'];

// Officieel finaleschema (programma "Finalewedstrijden MO15/13-junioren")
const SCHEDULE = [
  { id: 1, time: '08:28', end: '08:41', hal: 3, home: 'p1', away: 'p2' },
  { id: 2, time: '08:42', end: '08:55', hal: 1, home: 'pl1', away: 'p3' },
  { id: 3, time: '09:24', end: '09:37', hal: 1, home: 'p1', away: 'pl2' },
  { id: 4, time: '09:24', end: '09:37', hal: 2, home: 'p3', away: 'p2' },
  { id: 5, time: '10:06', end: '10:19', hal: 2, home: 'pl2', away: 'pl1' },
  { id: 6, time: '10:06', end: '10:19', hal: 3, home: 'p3', away: 'p1' },
  { id: 7, time: '10:48', end: '11:01', hal: 3, home: 'p2', away: 'pl1' },
  { id: 8, time: '11:02', end: '11:15', hal: 1, home: 'pl2', away: 'p3' },
  { id: 9, time: '11:44', end: '11:57', hal: 1, home: 'pl1', away: 'p1' },
  { id: 10, time: '11:44', end: '11:57', hal: 2, home: 'p2', away: 'pl2' },
];
const DEFAULT_SLOTS = { p1: 'Kloetinge 1', p2: 'SSV’65 - 2', p3: 'Bevelanders 1', pl1: 'SSV’65 - 1', pl2: 'Bevelanders MO13-2' };

export const configured = !!(FIREBASE_CONFIG && FIREBASE_CONFIG.databaseURL);

function freshState() {
  return {
    version: 1, updatedAt: Date.now(), slots: { ...DEFAULT_SLOTS },
    matches: SCHEDULE.map((m) => ({ ...m, hs: 0, as: 0, status: 'gepland' })),
    players: { pl1: [], p2: [] }, goals: [], prior: {}, nextGoalId: 1,
  };
}

// Firebase bewaart geen lege lijsten en maakt van lijsten met gaten objecten: hier rechtzetten.
const arr = (x) => (Array.isArray(x) ? x : x && typeof x === 'object' ? Object.values(x) : []).filter((v) => v != null);
export function normalize(s) {
  if (!s || !s.matches) return null;
  s.matches = arr(s.matches).map((m) => ({ ...m, hs: m.hs || 0, as: m.as || 0 }));
  s.slots = { ...DEFAULT_SLOTS, ...(s.slots || {}) };
  const pl = s.players || {};
  s.players = {};
  for (const k of SLOT_KEYS) if (pl[k] || k === 'pl1' || k === 'p2') s.players[k] = arr(pl[k]);
  s.goals = arr(s.goals);
  s.prior = s.prior || {};
  if (!s.nextGoalId) s.nextGoalId = s.goals.reduce((a, g) => Math.max(a, g.id), 0) + 1;
  s.version = s.version || 1;
  return s;
}

const clampGoal = (n) => Math.max(0, Math.min(99, Math.trunc(Number(n) || 0)));
const cleanName = (n) => String(n || '').replace(/\s+/g, ' ').replace(/[.#$\[\]\/]/g, '').trim().slice(0, 30);

function addPlayer(state, slot, name) {
  if (!name) return;
  const list = (state.players[slot] = state.players[slot] || []);
  if (!list.some((n) => n.toLowerCase() === name.toLowerCase())) list.push(name);
}
function trimGoals(state, match) {
  for (const [slot, key] of [[match.home, 'hs'], [match.away, 'as']]) {
    const mine = state.goals.filter((g) => g.match === match.id && g.slot === slot);
    while (mine.length > match[key]) { const last = mine.pop(); state.goals = state.goals.filter((g) => g !== last); }
  }
}

class Refused extends Error {}

// Dezelfde acties als de vroegere server-API
function mutate(state, url, b) {
  const m = url.match(/^\/api\/match\/(\d+)$/);
  if (m) {
    const match = state.matches.find((x) => x.id === Number(m[1]));
    if (!match) throw new Refused('onbekende wedstrijd');
    if (b.op === 'inc') {
      const key = b.side === 'away' ? 'as' : 'hs';
      match[key] = clampGoal(match[key] + (Number(b.delta) < 0 ? -1 : 1));
      if (match.status === 'gepland') match.status = 'live';
    } else if (b.op === 'status') {
      if (!['gepland', 'live', 'klaar'].includes(b.status)) throw new Refused('status');
      match.status = b.status;
    } else if (b.op === 'reset') {
      match.hs = 0; match.as = 0; match.status = 'gepland';
    } else if (b.op === 'assign') {
      const slot = b.side === 'away' ? match.away : match.home;
      const key = b.side === 'away' ? 'as' : 'hs';
      const player = cleanName(b.player);
      if (!player) throw new Refused('naam ontbreekt');
      if (state.goals.filter((g) => g.match === match.id && g.slot === slot).length >= match[key]) throw new Refused('alle doelpunten hebben al een maker');
      state.goals.push({ id: state.nextGoalId++, match: match.id, slot, player });
      addPlayer(state, slot, player);
    } else if (b.op === 'scorer') {
      const g = state.goals.find((x) => x.id === Number(b.goalId) && x.match === match.id);
      if (!g) throw new Refused('doelpunt niet gevonden');
      const player = cleanName(b.player);
      if (player) { g.player = player; addPlayer(state, g.slot, player); } else state.goals = state.goals.filter((x) => x !== g);
    } else throw new Refused('onbekende actie');
    trimGoals(state, match);
  } else if (url === '/api/slots') {
    for (const k of SLOT_KEYS) if (typeof b[k] === 'string' && b[k].trim()) state.slots[k] = b[k].trim().slice(0, 40);
  } else if (url === '/api/players') {
    if (!SLOT_KEYS.includes(b.slot)) throw new Refused('onbekend team');
    if (b.add) addPlayer(state, b.slot, cleanName(b.add));
    if (b.remove) state.players[b.slot] = (state.players[b.slot] || []).filter((n) => n !== b.remove);
  } else if (url === '/api/prior') {
    if (!SLOT_KEYS.includes(b.slot)) throw new Refused('onbekend team');
    const player = cleanName(b.player);
    if (!player) throw new Refused('naam ontbreekt');
    const t = (state.prior[b.slot] = state.prior[b.slot] || {});
    t[player] = Math.max(0, Math.min(99, (t[player] || 0) + (Number(b.delta) < 0 ? -1 : 1)));
    if (!t[player]) delete t[player];
    addPlayer(state, b.slot, player);
  } else if (url === '/api/reset-all') {
    const keep = { slots: state.slots, players: state.players, prior: state.prior, version: state.version };
    Object.assign(state, freshState(), keep);
  } else throw new Refused('onbekende actie');
  state.version += 1;
  state.updatedAt = Date.now();
  return state;
}

let db = null;
if (configured) db = getDatabase(initializeApp(FIREBASE_CONFIG));

export async function post(url, body) {
  if (!db) throw new Error('app is nog niet gekoppeld aan Firebase');
  let refused = null;
  const res = await runTransaction(ref(db, 'state'), (cur) => {
    refused = null;
    const s = normalize(cur) || freshState();
    try { return mutate(s, url, body); } catch (e) { if (e instanceof Refused) { refused = e; return; } throw e; }
  });
  if (refused) throw refused;
  return normalize(res.snapshot.val());
}

export function subscribe(onState, onConn) {
  if (!db) { onConn(false); return; }
  onValue(ref(db, 'state'), (snap) => { const s = normalize(snap.val()); if (s) onState(s); else onState(normalize(freshState())); });
  onValue(ref(db, '.info/connected'), (snap) => onConn(snap.val() === true));
}
