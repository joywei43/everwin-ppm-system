import React, { useEffect, useState } from 'react';
import MemberInput from './MemberInput';
import { GAME_TYPES } from './LevelDialog';
import { resolveMember } from './cloud';
import { loadWait, placeLabel, placesFor, saveWait, samePlayer, SeatedPlayer, WaitRoom } from './waitlist';

// Waiting list for the floor: only existing members can be added (picked from the member list),
// and a player who is already waiting cannot be added twice. Each player waits for one table, or any table of the game;
// with one table open it is that table. A seated player may only wait for another table (table change).
export default function Queue({ seated = [], tables = [] }: { seated?: SeatedPlayer[]; tables?: { name: string; game: string }[] }) {
  const [room, setRoom] = useState<WaitRoom | null>(null), [game, setGame] = useState('50 / 100 NLH'), [name, setName] = useState(''), [message, setMessage] = useState(''), [busy, setBusy] = useState(false), [onWay, setOnWay] = useState(false), [pick, setPick] = useState('');
  const load = async () => { const d = await loadWait(); setRoom(d); return d; };
  useEffect(() => { load().catch((e) => setMessage(e.message)); const id = setInterval(() => load().catch(() => {}), 5000); return () => clearInterval(id); }, []);
  const save = async (change: Parameters<typeof saveWait>[0], ok = 'Waiting list saved') => {
    if (busy || !room) return; setBusy(true);
    try { setRoom(await saveWait(change, room)); setMessage(ok); } catch (e) { setMessage((e as Error).message); await load().catch(() => {}); } finally { setBusy(false); }
  };
  const add = async () => {
    const typed = name.trim(); if (!typed || busy) return;
    setBusy(true); let r: Awaited<ReturnType<typeof resolveMember>> = null;
    try { r = await resolveMember(typed); } finally { setBusy(false); }
    if (!r) { setMessage('Cannot check the member list right now. Try again.'); return; }
    if (!r.member) { setMessage(`"${typed}" is not a member. Pick a member from the list (type a name or member number).`); return; }
    const no = r.member.member_no.replace(/^EV-/i, ''), label = `${(r.member.nickname || r.member.name || no).trim().slice(0, 45)} (${no})`;
    const table = choice, sits = seated.find((x) => samePlayer(x.name, label));
    if (sits && (!table || table === sits.table)) { setMessage(open.length > 1 ? `${label} is seated at ${sits.table}. To move tables, pick the table he waits for (not ${sits.table}).` : `${label} is already seated at ${sits.table}.`); return; }
    const s = room!.state;
    const dup = s.queue.find((p) => samePlayer(p.name, label)) || Object.values(s.calls || {}).find((c) => c && samePlayer(c.name, label));
    if (dup) { setMessage(`${label} is already waiting (${dup.game}${dup.table ? ' · ' + dup.table : ''}).`); return; }
    await save((st) => { if (st.queue.some((p) => samePlayer(p.name, label))) return false; st.queue.push({ num: st.counters[game]++, name: label, member_no: no, game, ...(onWay ? { onWay: true } : {}), ...(table ? { table } : {}) }); }, `${label} added to ${game}${table ? ' for ' + table : ''}${onWay ? ' (on the way)' : ''}`);
    setName(''); setOnWay(false); setPick('');
  };
  // Open tables of this game: one → the player waits for it; two or more → any table, or the one picked.
  const open = tables.filter((t) => t.game === game), choice = open.length === 1 ? open[0].name : open.some((t) => t.name === pick) ? pick : '';
  const tableSelect = (value: string, onChange: (v: string) => void, label: string) => <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}><option value="">Any table</option>{[...new Set([...open.map((t) => t.name), ...(value ? [value] : [])])].map((n) => <option key={n} value={n}>{n}</option>)}</select>;
  if (!room) return <p>{message || 'Loading waiting list…'}</p>;
  const s = room.state, waiting = s.queue.filter((p) => p.game === game).sort((a, b) => a.num - b.num), called = s.calls[game];
  const places = placesFor(s.queue, game, open.map((t) => t.name));
  return <section style={{ padding: 24, background: '#fff', color: '#123', marginTop: 20 }}><h2>Waiting list & calls</h2>
    <fieldset disabled={busy} style={{ border: 0 }}>
      <select aria-label="Queue game" value={game} onChange={(e) => setGame(e.target.value)}>{Object.keys(s.counters).filter((g) => GAME_TYPES.some((t) => g.endsWith(' ' + t)) || g === game || s.queue.some((p) => p.game === g) || s.calls[g]).map((g) => <option key={g}>{g}</option>)}</select>
      <form onSubmit={(e) => { e.preventDefault(); add(); }} style={{ display: 'flex', gap: 6, alignItems: 'flex-start', marginTop: 6 }}>
        <div style={{ width: 260 }}><MemberInput value={name} disabled={busy} placeholder="Member name or number" onChange={(e) => setName(e.target.value)} /></div>
        {open.length > 1 ? tableSelect(choice, setPick, 'Table the player waits for') : open.length === 1 ? <span style={{ alignSelf: 'center' }}>for {open[0].name}</span> : null}
        <select aria-label="Where is the player" value={onWay ? 'way' : 'house'} onChange={(e) => setOnWay(e.target.value === 'way')}><option value="house">Waiting in house</option><option value="way">On the way</option></select>
        <button disabled={!name.trim()}>Add to queue</button>
      </form>
      <p>Current call: {called ? called.name + (called.table ? ' (for ' + called.table + ')' : '') : '—'}</p>
      <button disabled={!!called || !waiting.length} onClick={() => save((st) => { st.calls[game] = waiting[0]; st.queue = st.queue.filter((p) => !(p.game === game && p.num === waiting[0].num)); })}>Call next</button>
      <button disabled={!called} onClick={() => save((st) => { delete st.calls[game]; })}>Clear call / no-show</button>
      <p>Seat the called player in the PPM seat panel: they come off the waiting list by themselves.</p>
      <ul style={{ listStyle: 'none', paddingLeft: 0 }}>{waiting.map((p) => <li key={p.num}><b>{placeLabel(places.get(p.num))}</b> {p.name} {open.length > 1 || (p.table && !open.some((t) => t.name === p.table)) ? tableSelect(p.table || '', (v) => save((st) => { const x = st.queue.find((q) => q.game === game && q.num === p.num); if (!x) return false; if (v) x.table = v; else delete x.table; }, `${p.name} waits for ${v || 'any table'}`), 'Table ' + p.name + ' waits for') : <span>for {p.table || 'any table'}</span>}{seated.find((x) => samePlayer(x.name, p.name)) ? <i> (now at {seated.find((x) => samePlayer(x.name, p.name))!.table} · table change)</i> : null} <b style={{ color: p.onWay ? '#b45309' : '#047857' }}>{p.onWay ? 'On the way' : 'In house'}</b> <button title={p.onWay ? 'The player has arrived' : 'The player is not here yet'} onClick={() => save((st) => { const x = st.queue.find((q) => q.game === game && q.num === p.num); if (!x) return false; if (x.onWay) delete x.onWay; else x.onWay = true; }, p.onWay ? `${p.name}: waiting in house` : `${p.name}: on the way`)}>{p.onWay ? 'Arrived' : 'On the way'}</button> <button onClick={() => { if (window.confirm(`Remove ${p.name} from the waiting list?`)) save((st) => { st.queue = st.queue.filter((x) => !(x.game === game && x.num === p.num)); }); }}>Remove</button></li>)}</ul>
      <p role="status">{message}</p>
    </fieldset></section>;
}
