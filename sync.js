// Real-time multi-device sync via Firebase Realtime Database (Spark free tier, no billing required)

const SYNC_CONFIG_KEY = 'rodinna_kasicka_sync_v1';
const FIREBASE_VERSION = '11.6.0';

// Default Firebase Realtime Database URL & shared family room code for instant multi-device sync
export const DEFAULT_FIREBASE_DB_URL = 'https://kasicka-8f12a-default-rtdb.europe-west1.firebasedatabase.app';
export const DEFAULT_ROOM_CODE = 'rodina-8f12a-spolecna';

let sdkPromise = null;
let activeApp = null;
let activeDb = null;
let unsubRoom = null;
let unsubConn = null;
let activeRoomId = null;
let activeDbUrl = '';

function loadFirebaseSdk() {
  if (!sdkPromise) {
    sdkPromise = Promise.all([
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-database.js`),
    ]).then(([appMod, dbMod]) => ({ appMod, dbMod }));
  }
  return sdkPromise;
}

export function normalizeDbUrl(raw) {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    const host = parsed.hostname.toLowerCase();
    if (!host.endsWith('.firebasedatabase.app') && !host.endsWith('.firebaseio.com')) {
      return '';
    }
    return `https://${parsed.host}`;
  } catch {
    return '';
  }
}

export function normalizeRoomCode(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 64);
}

export function generateRoomCode() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(12);
  if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let code = 'rodina-';
  for (let i = 0; i < bytes.length; i++) {
    code += alphabet[bytes[i] % alphabet.length];
  }
  return code;
}

export function loadSyncConfig() {
  let saved = { dbUrl: DEFAULT_FIREBASE_DB_URL, roomCode: DEFAULT_ROOM_CODE, disconnected: false };
  try {
    const raw = localStorage.getItem(SYNC_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.disconnected) {
        saved = {
          dbUrl: normalizeDbUrl(parsed.dbUrl) || DEFAULT_FIREBASE_DB_URL,
          roomCode: '',
          disconnected: true,
        };
      } else {
        saved = {
          dbUrl: normalizeDbUrl(parsed.dbUrl) || DEFAULT_FIREBASE_DB_URL,
          roomCode: normalizeRoomCode(parsed.roomCode) || DEFAULT_ROOM_CODE,
          disconnected: false,
        };
      }
    }
  } catch {
    // ignore storage errors
  }

  // Check URL invite params (?rodina=...&db=...)
  try {
    const params = new URLSearchParams(window.location.search);
    const paramRoom = normalizeRoomCode(params.get('rodina'));
    const paramDb = normalizeDbUrl(params.get('db'));
    let changed = false;
    if (paramDb) {
      saved.dbUrl = paramDb;
      saved.disconnected = false;
      changed = true;
    }
    if (paramRoom && paramRoom.length >= 12) {
      saved.roomCode = paramRoom;
      saved.disconnected = false;
      changed = true;
    }
    if (changed) {
      saveSyncConfig(saved);
    }
  } catch {
    // ignore URL parsing errors
  }

  return saved;
}

export function saveSyncConfig(cfg) {
  const clean = {
    dbUrl: normalizeDbUrl(cfg.dbUrl) || DEFAULT_FIREBASE_DB_URL,
    roomCode: normalizeRoomCode(cfg.roomCode),
    disconnected: false,
  };
  try {
    localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(clean));
  } catch {
    // ignore
  }
  return clean;
}

export function clearSyncConfig() {
  const clean = { dbUrl: DEFAULT_FIREBASE_DB_URL, roomCode: '', disconnected: true };
  try {
    localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(clean));
  } catch {
    // ignore
  }
  return clean;
}

export function buildInviteUrl(dbUrl, roomCode) {
  const url = new URL(window.location.href);
  url.hash = '#kasicka';
  url.search = '';
  if (roomCode && roomCode !== DEFAULT_ROOM_CODE) {
    url.searchParams.set('rodina', roomCode);
  }
  if (dbUrl && dbUrl !== DEFAULT_FIREBASE_DB_URL) {
    url.searchParams.set('db', dbUrl);
  }
  return url.toString();
}

function stateToRoomPayload(state) {
  const membersMap = {};
  (state.members || []).forEach((m, idx) => {
    membersMap[m.id] = {
      id: m.id,
      name: m.name,
      colorKey: m.colorKey,
      order: idx,
    };
  });

  const entriesMap = {};
  (state.entries || []).forEach((e) => {
    const clean = {
      id: e.id,
      memberId: e.memberId,
      memberNameSnapshot: e.memberNameSnapshot || '',
      count: e.count,
      amountCzk: e.amountCzk,
      note: e.note || '',
      createdAt: e.createdAt,
    };
    if (e.settledId) clean.settledId = e.settledId;
    entriesMap[e.id] = clean;
  });

  const settlementsMap = {};
  (state.settlements || []).forEach((s) => {
    settlementsMap[s.id] = {
      id: s.id,
      totalCzk: s.totalCzk,
      totalWords: s.totalWords,
      note: s.note || '',
      createdAt: s.createdAt,
    };
  });

  const configObj = {
    rateCzk: state.rateCzk,
    goalTitle: state.goalTitle,
    goalAmount: state.goalAmount,
    updatedAt: Date.now(),
  };
  if (state.pinHash) {
    configObj.pinHash = state.pinHash;
    configObj.kidsCanAdd = state.kidsCanAdd === true;
  }

  return {
    config: configObj,
    members: membersMap,
    entries: entriesMap,
    settlements: settlementsMap,
  };
}

function roomPayloadToState(val) {
  if (!val || typeof val !== 'object') return null;
  const cfg = val.config || {};
  const membersArr = val.members && typeof val.members === 'object'
    ? Object.values(val.members).sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
    : [];
  const entriesArr = val.entries && typeof val.entries === 'object'
    ? Object.values(val.entries).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    : [];
  const settlementsArr = val.settlements && typeof val.settlements === 'object'
    ? Object.values(val.settlements).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    : [];

  return {
    version: 1,
    rateCzk: Number.isInteger(cfg.rateCzk) ? cfg.rateCzk : 5,
    goalTitle: typeof cfg.goalTitle === 'string' && cfg.goalTitle.trim() ? cfg.goalTitle : 'Společná pizza nebo zmrzlina',
    goalAmount: Number.isInteger(cfg.goalAmount) ? cfg.goalAmount : 500,
    pinHash: typeof cfg.pinHash === 'string' ? cfg.pinHash : '',
    kidsCanAdd: cfg.kidsCanAdd === true,
    members: membersArr,
    entries: entriesArr,
    settlements: settlementsArr,
  };
}

export async function disconnectSync() {
  if (typeof unsubRoom === 'function') {
    unsubRoom();
    unsubRoom = null;
  }
  if (typeof unsubConn === 'function') {
    unsubConn();
    unsubConn = null;
  }
  activeDb = null;
  activeRoomId = null;
  activeDbUrl = '';
  if (activeApp) {
    try {
      const { appMod } = await loadFirebaseSdk();
      await appMod.deleteApp(activeApp);
    } catch {
      // ignore
    }
    activeApp = null;
  }
}

export function isSyncActive() {
  return Boolean(activeDb && activeRoomId);
}

export async function connectSync({ dbUrl, roomCode, getLocalState, onRemoteState, onStatus }) {
  await disconnectSync();

  const cleanUrl = normalizeDbUrl(dbUrl);
  const cleanRoom = normalizeRoomCode(roomCode);

  if (!cleanUrl || !cleanRoom || cleanRoom.length < 12) {
    onStatus({ state: 'local', message: 'Pouze v tomto zařízení' });
    return false;
  }

  onStatus({ state: 'connecting', message: 'Připojování k rodině…' });

  let sdk;
  try {
    sdk = await loadFirebaseSdk();
  } catch {
    onStatus({ state: 'error', message: 'Offline nebo blokované připojení k Firebase.' });
    return false;
  }

  const { appMod, dbMod } = sdk;
  try {
    activeApp = appMod.initializeApp({ databaseURL: cleanUrl }, `kasicka-${Date.now()}`);
    activeDb = dbMod.getDatabase(activeApp);
    activeRoomId = cleanRoom;
    activeDbUrl = cleanUrl;
  } catch (err) {
    onStatus({ state: 'error', message: `Neplatná adresa databáze (${err.message || 'chyba'}).` });
    return false;
  }

  const roomRef = dbMod.ref(activeDb, `rooms/${cleanRoom}`);
  const connRef = dbMod.ref(activeDb, '.info/connected');

  unsubConn = dbMod.onValue(connRef, (snap) => {
    const connected = snap.val() === true;
    if (connected) {
      onStatus({ state: 'connected', message: 'Živě propojeno' });
    } else if (activeRoomId) {
      onStatus({ state: 'offline', message: 'Offline (změny se odešlou po připojení)' });
    }
  });

  // Check if room exists; if empty, seed it with current local state
  try {
    const initialSnap = await dbMod.get(roomRef);
    if (!initialSnap.exists()) {
      const localState = getLocalState();
      await dbMod.set(roomRef, stateToRoomPayload(localState));
    }
  } catch (err) {
    const code = String(err && (err.code || err.message) || '');
    if (code.toLowerCase().includes('permission')) {
      onStatus({
        state: 'error',
        message: 'Databáze zamítla přístup. Zkontrolujte pravidla (database.rules.json) ve Firebase Console.',
      });
    } else {
      onStatus({
        state: 'error',
        message: 'Nepodařilo se připojit k Firebase databázi. Zkontrolujte URL a připojení.',
      });
    }
    return false;
  }

  unsubRoom = dbMod.onValue(
    roomRef,
    (snap) => {
      if (!snap.exists()) return;
      const remote = roomPayloadToState(snap.val());
      if (remote) onRemoteState(remote);
    },
    (err) => {
      onStatus({
        state: 'error',
        message: `Chyba synchronizace: ${err && err.message ? err.message : 'přístup odepřen'}.`,
      });
    }
  );

  return true;
}

// Atomic Firebase write helpers (conflict-free concurrent updates across phones)
async function getDbTools() {
  if (!activeDb || !activeRoomId) return null;
  const { dbMod } = await loadFirebaseSdk();
  return { db: activeDb, room: activeRoomId, dbMod };
}

export async function syncPutEntry(entry) {
  const ctx = await getDbTools();
  if (!ctx) return;
  const clean = {
    id: entry.id,
    memberId: entry.memberId,
    memberNameSnapshot: entry.memberNameSnapshot || '',
    count: entry.count,
    amountCzk: entry.amountCzk,
    note: entry.note || '',
    createdAt: entry.createdAt,
  };
  if (entry.settledId) clean.settledId = entry.settledId;
  await ctx.dbMod.set(ctx.dbMod.ref(ctx.db, `rooms/${ctx.room}/entries/${entry.id}`), clean);
}

export async function syncDeleteEntry(entryId) {
  const ctx = await getDbTools();
  if (!ctx) return;
  await ctx.dbMod.remove(ctx.dbMod.ref(ctx.db, `rooms/${ctx.room}/entries/${entryId}`));
}

export async function syncPutMember(member, orderIndex) {
  const ctx = await getDbTools();
  if (!ctx) return;
  await ctx.dbMod.set(ctx.dbMod.ref(ctx.db, `rooms/${ctx.room}/members/${member.id}`), {
    id: member.id,
    name: member.name,
    colorKey: member.colorKey,
    order: orderIndex,
  });
}

export async function syncDeleteMember(memberId) {
  const ctx = await getDbTools();
  if (!ctx) return;
  await ctx.dbMod.remove(ctx.dbMod.ref(ctx.db, `rooms/${ctx.room}/members/${memberId}`));
}

export async function syncPutConfig(state) {
  const ctx = await getDbTools();
  if (!ctx) return;
  const payload = {
    rateCzk: state.rateCzk,
    goalTitle: state.goalTitle,
    goalAmount: state.goalAmount,
    updatedAt: Date.now(),
  };
  if (state.pinHash) {
    payload.pinHash = state.pinHash;
    payload.kidsCanAdd = state.kidsCanAdd === true;
  }
  await ctx.dbMod.set(ctx.dbMod.ref(ctx.db, `rooms/${ctx.room}/config`), payload);
}

export async function syncApplySettlement(settlement, affectedEntryIds) {
  const ctx = await getDbTools();
  if (!ctx) return;
  const updates = {};
  updates[`settlements/${settlement.id}`] = {
    id: settlement.id,
    totalCzk: settlement.totalCzk,
    totalWords: settlement.totalWords,
    note: settlement.note || '',
    createdAt: settlement.createdAt,
  };
  affectedEntryIds.forEach((eid) => {
    updates[`entries/${eid}/settledId`] = settlement.id;
  });
  await ctx.dbMod.update(ctx.dbMod.ref(ctx.db, `rooms/${ctx.room}`), updates);
}

export async function syncUndoSettlement(settlementId, affectedEntryIds) {
  const ctx = await getDbTools();
  if (!ctx) return;
  const updates = {};
  updates[`settlements/${settlementId}`] = null;
  affectedEntryIds.forEach((eid) => {
    updates[`entries/${eid}/settledId`] = null;
  });
  await ctx.dbMod.update(ctx.dbMod.ref(ctx.db, `rooms/${ctx.room}`), updates);
}

export async function syncReplaceAll(state) {
  const ctx = await getDbTools();
  if (!ctx) return;
  await ctx.dbMod.set(ctx.dbMod.ref(ctx.db, `rooms/${ctx.room}`), stateToRoomPayload(state));
}

export function getActiveSyncInfo() {
  return { dbUrl: activeDbUrl, roomCode: activeRoomId || '' };
}
