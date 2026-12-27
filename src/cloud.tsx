import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { TableState } from './App';
const API = ((import.meta as any).env.VITE_API_URL || 'https://everest-waiting-api.drumsjw47.workers.dev').replace(/\/$/, '');
export function useCloudTables(initial: () => TableState[]) {
  const [tables, putTables] = useState<TableState[]>(initial);
  const current = useRef(tables), version = useRef(0), locked = useRef(false);
  const refreshing = useRef<Promise<void> | null>(null);
  const [token, setToken] = useState(() => sessionStorage.getItem('ppm-session') || '');
  const [ready, setReady] = useState(false), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  // Result of copying finished sessions to the member system, shown to staff right after Leave.
  const [notice, setNotice] = useState<{ kind: 'ok' | 'warn' | 'error'; text: string } | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showSync = (sync: any) => {
    if (!sync) return;
    let next: { kind: 'ok' | 'warn' | 'error'; text: string } | null = null;
    if (sync.error) next = { kind: 'error', text: `會員系統未更新 · Not recorded: ${sync.error} — 5 分鐘內會自動重試 (retries automatically)` };
    else if (sync.inserted && Array.isArray(sync.sessions)) {
      const lost = sync.sessions.filter((x: any) => !x.member_no);
      next = { kind: lost.length ? 'warn' : 'ok', text: '已寫入會員系統 · Recorded: ' + sync.sessions.map((x: any) => `${x.ref} → ${x.member_no || '未對應會員 (link in Unmatched PPM)'}`).join(' · ') };
    }
    if (!next) return;
    setNotice(next);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), next.kind === 'ok' ? 8000 : 20000);
  };
  // Players who bought in at the cage and wait for a seat (pop-up in PPM; the cage desk can seat them too).
  const [waiting, setWaiting] = useState<WaitingSeat[]>([]);
  const receive = useCallback((data: any) => {
    version.current = data.version;
    current.current = data.tables.length ? data.tables : initial();
    putTables(current.current);
  }, []);
  const request = async (path: string, method = 'GET', body?: unknown, auth = token) => {
    const res = await fetch(API + path, {method, headers: {'Content-Type':'application/json', ...(auth ? {Authorization:'Bearer '+auth}: {})}, ...(body === undefined ? {} : {body: JSON.stringify(body)})});
    const data = await res.json();
    if (!res.ok) {
      if (res.status === 401) { sessionStorage.removeItem('ppm-session'); setToken(''); setReady(false); }
      throw new Error(data.error || 'Connection failed');
    }
    return data;
  };
  useEffect(() => {
    if (!token) return;
    let disposed = false;
    async function refresh() {
      if (locked.current || refreshing.current) return;
      request('/ppm/waiting').then((w) => { if (!disposed && Array.isArray(w.waiting)) setWaiting(w.waiting); }).catch(() => {});
      try { const data = await request('/ppm'); if (!disposed) { receive(data); setReady(true); setMessage(data.version ? 'Connected · Live Update synced' : 'Connected · Start a table to publish PPM tables'); } }
      catch (e) { if (!disposed) setMessage(String((e as Error).message)); }

    }
    const poll = () => { if (locked.current || refreshing.current) return; refreshing.current = refresh().finally(()=>{refreshing.current=null;}); };
    poll(); const id = window.setInterval(poll, 3000);
    return () => { disposed = true; clearInterval(id); };
  }, [token, receive]);
  const setTables: React.Dispatch<React.SetStateAction<TableState[]>> = (change) => {
    // Senior Dealer accounts can watch the tables but not change them.
    if (sessionStorage.getItem('ppm-role') === 'senior') { setMessage('唯讀帳號 Read only (Senior Dealer) · 無法修改'); return; }
    if (locked.current) { setMessage('Sync in progress. Please retry.'); return; }
    locked.current = true; setBusy(true); setMessage('Saving…');
    (async () => {
      try {
        if (refreshing.current) await refreshing.current;
        const next = typeof change === 'function' ? change(current.current) : change;
        const data = await request('/ppm','PUT',{version:version.current,tables:next});
        receive(data); setMessage('Saved · Live Update synced'); showSync(data.sync);
      } catch(e) {
        setMessage((e as Error).message); try {receive(await request('/ppm'));} catch {}
      } finally {locked.current=false;setBusy(false);}
    })();
  };
  // Seat a player from the cage list: the server writes the seat (member no., buy-in, start time) and returns the new state.
  const seatWaiting = async (id: number, tableId: number, seatId: number): Promise<string | null> => {
    if (sessionStorage.getItem('ppm-role') === 'senior') return '唯讀帳號 Read only (Senior Dealer)';
    if (locked.current) return 'Sync in progress. Please retry.';
    locked.current = true; setBusy(true);
    try {
      if (refreshing.current) await refreshing.current;
      const data = await request('/ppm/seat', 'POST', { id, table_id: tableId, seat_id: seatId });
      receive(data); setWaiting((w) => w.filter((x) => x.id !== id)); setMessage('Seated · Live Update synced'); return null;
    } catch (e) {
      const msg = (e as Error).message; setMessage(msg); try { receive(await request('/ppm')); } catch {} return msg;
    } finally { locked.current = false; setBusy(false); }
  };
  // Hold chips: the player stands up, his chips wait at the cage, he waits for a seat (HOLD). The server frees the seat and tells the cage.
  const holdSeat = async (tableId: number, seatId: number, amount: number): Promise<string | null> => {
    if (sessionStorage.getItem('ppm-role') === 'senior') return '唯讀帳號 Read only (Senior Dealer)';
    if (locked.current) return 'Sync in progress. Please retry.';
    locked.current = true; setBusy(true);
    try {
      if (refreshing.current) await refreshing.current;
      const data = await request('/ppm/hold', 'POST', { table_id: tableId, seat_id: seatId, amount });
      receive(data); setMessage('Chips on hold · waiting for a seat');
      request('/ppm/waiting').then((w) => { if (Array.isArray(w.waiting)) setWaiting(w.waiting); }).catch(() => {});
      return null;
    } catch (e) {
      const msg = (e as Error).message; setMessage(msg); try { receive(await request('/ppm')); } catch {} return msg;
    } finally { locked.current = false; setBusy(false); }
  };
  // Undo a Leave / Busted pressed by mistake (within 30 min, before the cage pays). seatId: another free seat when his own is taken.
  const undoLeave = async (tableId: number, memberId: string, endTime: string, seatId?: number): Promise<{ error: string; code?: string } | null> => {
    if (sessionStorage.getItem('ppm-role') === 'senior') return { error: '唯讀帳號 Read only (Senior Dealer)' };
    if (locked.current) return { error: 'Sync in progress. Please retry.' };
    locked.current = true; setBusy(true);
    try {
      if (refreshing.current) await refreshing.current;
      const res = await fetch(API + '/ppm/undo-leave', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ table_id: tableId, member_id: memberId, end_time: endTime, ...(seatId ? { seat_id: seatId } : {}) }) });
      const data = await res.json();
      if (!res.ok) { try { receive(await request('/ppm')); } catch {} return { error: data.error || 'Connection failed', code: data.code }; }
      receive(data); setMessage(`Undone · ${memberId} back at ${data.table} #${data.seat}`); return null;
    } catch (e) { return { error: (e as Error).message }; }
    finally { locked.current = false; setBusy(false); }
  };
  // Not playing (bought in, or chips on hold): the cage gets a cash-out request; the player leaves the list once the cage pays. undo: back to waiting.
  const notPlaying = async (id: number, undo = false) => {
    if (sessionStorage.getItem('ppm-role') === 'senior') { setMessage('唯讀帳號 Read only (Senior Dealer)'); return; }
    try { await request('/ppm/waiting/' + id + '/cash-out', 'POST', undo ? { cancel: true } : {}); setWaiting((w) => w.map((x) => x.id === id ? { ...x, cashout_at: undo ? null : Math.floor(Date.now() / 1000) } : x)); }
    catch (e) { setMessage((e as Error).message); window.alert((e as Error).message); }
  };
  const login = async (username: string, password: string) => {
    setBusy(true);
    try { const data = await request('/login','POST',{username:username.trim(),password},'');
      if (data.role === 'dealer') { await fetch(API + '/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + data.token } }).catch(() => {}); setMessage('Dealer accounts can only use the insurance app. 荷官帳號只能使用保險系統。'); return; }
      sessionStorage.setItem('ppm-role', data.role || '');sessionStorage.setItem('ppm-session',data.token);if(data.user)sessionStorage.setItem('ppm-user',data.user);setToken(data.token);setMessage('Connecting…'); }
    catch(e){setMessage((e as Error).message);}finally{setBusy(false);}
  };
  const logout = async () => {try {await request('/logout','POST',{});}finally{sessionStorage.removeItem('ppm-session');sessionStorage.removeItem('ppm-user');sessionStorage.removeItem('ppm-role');setToken('');setReady(false);}};
  return {tables,setTables,ready,busy,message,notice,login,logout,waiting,seatWaiting,notPlaying,holdSeat,undoLeave};
}
export function CloudLogin({cloud}:{cloud:ReturnType<typeof useCloudTables>}) {
  const [username,setUsername]=useState('');
  const [password,setPassword]=useState('');
  return <main style={{maxWidth:420,margin:'60px auto',padding:24}}><h1>Everwin PPM</h1><p>Staff sign in</p><form style={{display:'grid',gap:10}} onSubmit={e=>{e.preventDefault();cloud.login(username,password);}}><label>Username <input aria-label="Username" autoComplete="username" autoCapitalize="off" spellCheck={false} maxLength={60} value={username} onChange={e=>setUsername(e.target.value)} required/></label><label>Password <input aria-label="Password" type="password" autoComplete="current-password" maxLength={200} value={password} onChange={e=>setPassword(e.target.value)} required/></label><button disabled={cloud.busy}>Sign in</button></form><p role="alert">{cloud.message}</p></main>;
}

export interface WaitingSeat { id: number; member_no: string; name: string; amount: number; created_at: number; created_by: string; nationality?: string | null; hold_amount?: number | null; cashout_at?: number | null; }

export interface MemberHit { member_no: string; name: string; nickname: string; nick_label?: string; nationality?: string; group_name: string | null; status: string; }
// Member lookup for the seat input. Returns [] on any error so typing never breaks PPM.
export async function searchMembers(q: string): Promise<MemberHit[]> {
  const token = sessionStorage.getItem('ppm-session');
  if (!token || !q.trim()) return [];
  try {
    const res = await fetch(API + '/members?limit=6&q=' + encodeURIComponent(q.trim()), { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.members) ? data.members : [];
  } catch { return []; }
}

export interface MemberBrief { member_no: string; nickname: string; name: string; nationality?: string; status?: string; }
// Is the typed name a member? Returns null when the check cannot run (offline), so seating never gets stuck.
export async function resolveMember(ref: string): Promise<{ member: MemberBrief | null; suggestions: MemberBrief[] } | null> {
  const token = sessionStorage.getItem('ppm-session');
  if (!token || !ref.trim()) return null;
  try {
    const res = await fetch(API + '/members/resolve?ref=' + encodeURIComponent(ref.trim()), { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) return null;
    const j = await res.json();
    return j && Array.isArray(j.suggestions) ? j : null;
  } catch { return null; }
}
export interface GroupOpt { id: string; name: string; label?: string | null; }
// Player groups for the quick-add form (retired groups left out).
export async function fetchGroups(): Promise<GroupOpt[]> {
  const token = sessionStorage.getItem('ppm-session');
  if (!token) return [];
  try {
    const res = await fetch(API + '/groups', { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) return [];
    const j = await res.json();
    return Array.isArray(j.groups) ? j.groups.filter((g: any) => g.active !== 0).map((g: any) => ({ id: g.id, name: g.name, label: g.label || null })) : [];
  } catch { return []; }
}
export type QuickAddResult = { member_no: string } | { duplicates: (MemberBrief & { why?: string[] })[] } | { error: string };
// Add a new member at the table: nickname, nationality and group; the rest is filled in later in the admin console.
export async function quickAddMember(body: { nickname: string; nationality: string; group_id: string; where: string; confirm_duplicate?: boolean }): Promise<QuickAddResult> {
  const token = sessionStorage.getItem('ppm-session');
  if (!token) return { error: 'Not signed in.' };
  try {
    const res = await fetch(API + '/members', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, quick: true }) });
    const j = await res.json().catch(() => ({}));
    if (res.status === 409 && j.code === 'possible_duplicate') return { duplicates: j.matches || [] };
    if (!res.ok || !j.member_no) return { error: j.error || 'Could not add the member (' + res.status + ').' };
    return { member_no: j.member_no };
  } catch { return { error: 'No connection. Seat as guest and add the member later.' }; }
}
// Before closing a table: players not matched to a member and sessions without a cash-out.
export async function closeCheck(table: string): Promise<{ unmatched: { seat: number; ref: string; left: boolean }[]; missing_cash_out: { seat: number; ref: string }[] } | null> {
  const token = sessionStorage.getItem('ppm-session');
  if (!token) return null;
  try {
    const res = await fetch(API + '/sessions/close-check?table=' + encodeURIComponent(table), { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) return null;
    const j = await res.json();
    return j && Array.isArray(j.unmatched) && Array.isArray(j.missing_cash_out) ? j : null;
  } catch { return null; }
}
// Member photos for the seat cards (cached; null when the member has no photo).
const photoCache = new Map<string, Promise<string | null>>();
export function memberPhoto(no: string): Promise<string | null> {
  const token = sessionStorage.getItem('ppm-session');
  if (!token) return Promise.resolve(null);
  if (!photoCache.has(no)) {
    photoCache.set(no, fetch(API + '/members/' + encodeURIComponent(no) + '/photo', { headers: { Authorization: 'Bearer ' + token } })
      .then(async (r) => (r.ok ? (await r.json()).data || null : null)).catch(() => null));
  }
  return photoCache.get(no)!;
}
// "EV-222222" or "SK (222222)" → "EV-222222"; '' when no member number is in it.
export function memberNoOfRef(ref: string): string {
  const m = /\((?:EV-?)?(\d{6})\)\s*$/i.exec(ref || '') || /^(?:EV-?)?(\d{6})$/i.exec((ref || '').trim());
  return m ? 'EV-' + m[1] : '';
}
// Nicknames for seat cards and dialogs (cached; '' when unknown or offline).
const nameCache = new Map<string, string>();
const namePending = new Map<string, Promise<string>>();
export function memberNameNow(ref: string): string {
  const typed = /^(.*?)\s*\((?:EV-?)?\d{6}\)\s*$/i.exec(ref || '');
  if (typed && typed[1].trim()) return typed[1].trim();
  return nameCache.get(memberNoOfRef(ref)) || '';
}
export function memberName(ref: string): Promise<string> {
  const now = memberNameNow(ref), no = memberNoOfRef(ref);
  if (now || !no) return Promise.resolve(now);
  if (!namePending.has(no)) {
    namePending.set(no, resolveMember(no).then((r) => {
      const n = (r?.member?.nickname || r?.member?.name || '').trim();
      if (n) nameCache.set(no, n); else namePending.delete(no);
      return n;
    }).catch(() => { namePending.delete(no); return ''; }));
  }
  return namePending.get(no)!;
}
// "SK · EV-222222" for prompts and confirm boxes.
export function memberLabel(ref: string): string {
  const no = memberNoOfRef(ref), n = memberNameNow(ref);
  return no ? (n ? `${n} · ${no}` : no) : (ref || '').trim();
}
