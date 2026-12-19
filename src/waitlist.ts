// Waiting list kept by the waiting-list worker: one queue per game ("50 / 100 NLH"), plus the player each game is calling now.
export const WAIT_API = 'https://everest-waiting-api.drumsjw47.workers.dev';
// onWay: reserved and on the way (not in the room yet), shown as "RESERVED ON THE WAY" in the lineup post.
// table: the table the player waits for ("T2"); empty = any table of this game. A player seated at another table
// may wait for this one (table change, e.g. from the short table to the main table).
export interface WaitEntry { num: number; name: string; game: string; member_no?: string; onWay?: boolean; table?: string }
export interface SeatedPlayer { name: string; table: string }
export interface WaitState { queue: WaitEntry[]; calls: Record<string, WaitEntry>; counters: Record<string, number> }
export interface WaitRoom { version: number; state: WaitState }

export const tableName = (t: { id: number; name?: string }) => t.name || 'T' + t.id;
export const gameOf = (t: { blinds: string; gameType: string }) => `${String(t.blinds || '').trim()} ${String(t.gameType || '').trim()}`;
// The member number in "Nickname (000065)", or null.
export const memberNoOf = (name: string) => { const m = /\((?:EV-)?(\d{6})\)\s*$/i.exec(String(name || '')); return m ? m[1] : null; };
// Same player: same member number, or the same name when there is no number.
export const samePlayer = (a: string, b: string) => { const x = memberNoOf(a), y = memberNoOf(b); return x && y ? x === y : a.trim().toLowerCase() === b.trim().toLowerCase(); };

export async function loadWait(): Promise<WaitRoom> {
  const r = await fetch(WAIT_API + '/state');
  if (!r.ok) throw Error('Cannot load waiting list');
  return r.json();
}
// Change the list and save; on a version clash (another device saved first) load again and retry once.
export async function saveWait(change: (s: WaitState) => boolean | void, room?: WaitRoom): Promise<WaitRoom> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const cur = attempt === 0 && room ? room : await loadWait();
    const state: WaitState = structuredClone(cur.state);
    if (change(state) === false) return cur;
    const r = await fetch(WAIT_API + '/state', { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + sessionStorage.getItem('ppm-session') }, body: JSON.stringify({ version: cur.version, state }) });
    const d = await r.json().catch(() => ({}));
    if (r.ok) return loadWait();
    if (r.status !== 409 || attempt === 1) throw Error((d as any).error || 'Save failed');
  }
  return loadWait();
}

// A player sat down: take them off the waiting lists and clear their call, unless they wait for a different
// table than the one they sit at (table change).
export const offList = (p: WaitEntry, seated: SeatedPlayer[]) => seated.some((x) => samePlayer(x.name, p.name) && (!p.table || p.table === x.table));
export async function removeSeated(seated: SeatedPlayer[]): Promise<void> {
  if (!seated.length) return;
  const room = await loadWait();
  if (!room.state.queue.some((p) => offList(p, seated)) && !Object.values(room.state.calls || {}).some((c) => c && offList(c, seated))) return;
  await saveWait((s) => {
    s.queue = s.queue.filter((p) => !offList(p, seated));
    for (const [g, c] of Object.entries(s.calls || {})) if (c && offList(c, seated)) delete s.calls[g];
  }, room);
}

// Place in line per table, shown as "T2 - #1" (no running ticket numbers). Each table has its own line: players
// waiting for that table plus players waiting for any table, in the order they joined. A player waiting for any table
// gets a place in every open table of the game ("T1 - #2 · T2 - #1").
export function placesFor(queue: WaitEntry[], game: string, open: string[]): Map<number, { table: string; place: number }[]> {
  const mine = queue.filter((p) => p.game === game).sort((a, b) => a.num - b.num), out = new Map<number, { table: string; place: number }[]>();
  const lines = [...new Set([...open, ...mine.map((p) => p.table).filter((t): t is string => !!t)])].sort();
  for (const t of lines) {
    let n = 0;
    for (const p of mine) if (p.table === t || (!p.table && open.includes(t))) out.set(p.num, [...(out.get(p.num) || []), { table: t, place: ++n }]);
  }
  return out;
}
export const placeLabel = (places?: { table: string; place: number }[]) => (places && places.length ? places.map((x) => `${x.table} - #${x.place}`).join(' · ') : 'any table');

// Who to tell when a seat opens at this table: the player being called, else the first in line who waits for
// this table or any table of the game (players waiting for another table are skipped).
const forTable = (p: WaitEntry, table?: string) => !table || !p.table || p.table === table;
export async function nextFor(game: string, table?: string): Promise<WaitEntry | null> {
  const s = (await loadWait()).state;
  const c = s.calls?.[game];
  if (c && forTable(c, table)) return c;
  return s.queue.filter((p) => p.game === game && forTable(p, table)).sort((a, b) => a.num - b.num)[0] || null;
}
