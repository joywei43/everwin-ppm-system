const assert=require('node:assert/strict');
require('esbuild').buildSync({entryPoints:['src/App.tsx'],bundle:true,platform:'node',format:'cjs',outfile:'/tmp/ppm-app-test.cjs',external:['react'],define:{'import.meta.env':'{}'}});
// Resolve React from this project even when the bundle is in /tmp.
const Module=require('module');process.env.NODE_PATH=process.cwd()+'/node_modules';Module._initPaths();
const React=require('react'),{create,act}=require('react-test-renderer');
const mem=new Map([['ppm-session','test'],['ppm-user','Phoebe']]);global.sessionStorage={getItem:k=>mem.get(k),setItem:(k,v)=>mem.set(k,v),removeItem:k=>mem.delete(k)};
let poll,resolveRead,delay=false,version=0,tables=[],writes=0,confirmation=true,waiting=[],seatCalls=[],outCalls=[];
global.window={setInterval:f=>{if(!poll)poll=f;return 1},clearInterval(){},prompt(){return ''},confirm(){return confirmation},alert:m=>{throw Error(m)}};
const ok=d=>({ok:true,status:200,json:async()=>d});
global.fetch=async(url,opts={})=>{
 if(/\/members\/|\/sessions\//.test(url))return {ok:false,json:async()=>({})};
 if(url.endsWith('/state'))return ok({version:0,state:{queue:[],counters:{'50 / 100 NLH':1},calls:{}}});
 if(url.endsWith('/ppm/waiting'))return ok({waiting});
 if(/\/ppm\/waiting\/\d+\/cash-out$/.test(url)){const id=Number(url.split('/').at(-2)),c=JSON.parse(opts.body).cancel;outCalls.push([id,!!c]);waiting=waiting.map(w=>w.id===id?{...w,cashout_at:c?null:1}:w);return ok({ok:true})}
 // The server seats a player from the cage list (member no., buy-in, start time).
 if(url.endsWith('/ppm/seat')){const b=JSON.parse(opts.body);seatCalls.push(b);const w=waiting.find(x=>x.id===b.id);const t=tables.find(x=>x.id===b.table_id),s=t.seats.find(x=>x.id===b.seat_id);
  Object.assign(s,{memberId:w.member_no,status:'seated',lastActiveStart:Date.now(),sessionStart:'2026-11-22 21:00:00',buyInAmount:w.amount});waiting=waiting.filter(x=>x!==w);return ok({version:++version,tables})}
 if(opts.method==='PUT'){writes++;const b=JSON.parse(opts.body);assert.equal(b.version,version);tables=b.tables;return ok({version:++version,tables})}
 if(delay)await new Promise(r=>resolveRead=r);return ok({version,tables})};
const App=require('/tmp/ppm-app-test.cjs').default;
const flush=()=>new Promise(r=>setImmediate(r));
(async()=>{let app;await act(async()=>{app=create(React.createElement(App));await flush()});
const buttons=()=>app.root.findAllByType('button');const text=b=>[].concat(b.props.children).join('');const button=t=>buttons().find(b=>text(b)===t);
assert.ok(button('Start / Resume'),'English by default');
await act(async()=>app.root.findAllByType('button').find(b=>b.props.className==='lang-toggle-btn').props.onClick());
await act(async()=>{button('開桌 / 繼續').props.onClick();await flush()});
assert.ok(!button('上桌')&&!button('下桌')&&!buttons().some(b=>text(b).includes('加碼')),'Seat, Leave and + Chips are done at the cage now');
// A cage buy-in pops up; pick a free seat and seat the player.
waiting=[{id:7,member_no:'EV-000001',name:'Alice',amount:2500,created_at:Math.floor(Date.now()/1000),created_by:'Mary Anne',nationality:'Taiwan'}];
await act(async()=>{poll();await flush()});await act(async()=>{await flush()});
const dialog=()=>app.root.findAll(n=>n.props&&n.props.className==='cash-dialog cage-seat-dialog');
assert.equal(dialog().length,1,'pop-up for the waiting player');
await act(async()=>buttons().find(b=>b.props['aria-label']==='Seat 1').props.onClick());
await act(async()=>{buttons().find(b=>text(b).startsWith('入座 T1')).props.onClick();await flush()});
assert.deepEqual(seatCalls[0],{id:7,table_id:1,seat_id:1});assert.equal(tables[0].seats[0].memberId,'EV-000001');assert.equal(tables[0].seats[0].buyInAmount,2500);assert.equal(dialog().length,0,'pop-up closes');
// Later hides the pop-up; the list button opens it again.
waiting=[{id:8,member_no:'EV-000002',name:'Bob',amount:3000,created_at:Math.floor(Date.now()/1000),created_by:'Mary Anne'}];
await act(async()=>{poll();await flush()});await act(async()=>{await flush()});assert.equal(dialog().length,1);
await act(async()=>button('稍後').props.onClick());assert.equal(dialog().length,0);
await act(async()=>button('入座').props.onClick());assert.equal(dialog().length,1,'opened again from the waiting list');
await act(async()=>button('稍後').props.onClick());
// Not Playing: the cage is asked to cash out; no pop-up any more; Undo brings the player back. Works for chips on hold too.
await act(async()=>button('入座').props.onClick());await act(async()=>{button('不玩了・出金').props.onClick();await flush()});
assert.deepEqual(outCalls,[[8,false]]);assert.equal(dialog().length,0);assert.ok(!button('入座'),'no Seat while waiting for the cash-out');
await act(async()=>{button('復原').props.onClick();await flush()});assert.deepEqual(outCalls[1],[8,true]);assert.ok(button('入座'));
waiting=[{id:9,member_no:'EV-000003',name:'Hol',amount:700,hold_amount:700,created_at:1,created_by:''}];await act(async()=>{poll();await flush()});await act(async()=>{await flush()});assert.equal(dialog().length,0,'hold never pops up');
await act(async()=>button('入座').props.onClick());assert.ok(button('不玩了・出金'));await act(async()=>{button('不玩了・出金').props.onClick();await flush()});assert.deepEqual(outCalls[2],[9,false]);
waiting=[];await act(async()=>{poll();await flush()});await act(async()=>{await flush()});
// Rest and back keep the session.
await act(async()=>{button('休息').props.onClick();await flush()});assert.equal(tables[0].seats[0].status,'rest');
await act(async()=>{button('回座').props.onClick();await flush()});assert.equal(tables[0].seats[0].status,'seated');assert.equal(tables[0].seats[0].buyInAmount,2500);
// Change Seat on the same table: the session moves to seat 4 and back; start time and buy-in are kept.
{const start=tables[0].seats[0].sessionStart;const answers=['4','T1 1'];window.prompt=()=>answers.shift();
await act(async()=>{button('⇄ 換位').props.onClick();await flush()});assert.equal(tables[0].seats[0].status,'idle');assert.equal(tables[0].seats[3].memberId,'EV-000001');assert.equal(tables[0].seats[3].buyInAmount,2500);assert.equal(tables[0].seats[3].sessionStart,start);
await act(async()=>{button('⇄ 換位').props.onClick();await flush()});assert.equal(tables[0].seats[3].status,'idle');assert.equal(tables[0].seats[0].memberId,'EV-000001');assert.equal(tables[0].seats[0].status,'seated');}
// Cash-out ready tells the cage; pressing again cancels.
// Cash Out Request: the clock stops like Rest; cancel puts the player back in play.
await act(async()=>{button('Cash Out Request').props.onClick();await flush()});assert.equal(tables[0].seats[0].cashoutAsked.by,'Phoebe');assert.equal(tables[0].seats[0].status,'rest');assert.equal(tables[0].seats[0].lastActiveStart,null);assert.ok(!button('回座')&&!button('休息'),'no Rest/Back during a request');
// Everyone on Cash Out Request: the table can pause (and resume).
await act(async()=>{button('暫停牌桌').props.onClick();await flush()});assert.equal(tables[0].isRunning,false,'pause allowed when all players requested cash-out');
await act(async()=>{button('開桌 / 繼續').props.onClick();await flush()});assert.equal(tables[0].isRunning,true);
await act(async()=>{button('取消 Cash Out Request').props.onClick();await flush()});assert.equal(tables[0].seats[0].cashoutAsked,null);assert.equal(tables[0].seats[0].status,'seated');assert.ok(tables[0].seats[0].lastActiveStart);
// A player still in play blocks the pause.
{let msg='';const al=window.alert;window.alert=m=>{msg=m};await act(async()=>{button('暫停牌桌').props.onClick();await flush()});window.alert=al;assert.ok(msg,'warned');assert.equal(tables[0].isRunning,true);}
// Change level: a dialog confirms the new game and blinds.
{await act(async()=>button('換級別').props.onClick());const lf=()=>app.root.findAllByType('form').find(f=>f.props.className==='cash-dialog level-dialog');assert.ok(lf());
await act(async()=>lf().findAllByType('select')[0].props.onChange({target:{value:'PLO'}}));await act(async()=>{lf().props.onSubmit({preventDefault(){}});await flush()});assert.ok(!lf());assert.equal(tables[0].gameType,'PLO');}
// Reset is refused while anyone is still sitting (the seat would be wiped without a session).
{let msg='';const al=window.alert;window.alert=m=>{msg=m};await act(async()=>{button('Reset 本桌（匯出後清除）').props.onClick();await flush()});window.alert=al;
assert.ok(msg.includes('EV-000001')||msg.includes('Alice'),'lists who is still seated');assert.equal(tables[0].seats[0].status,'seated','nobody cleared');}
// Left without the cage: still asks for the cash-out, so the session is complete.
const cashForm=()=>app.root.findAllByType('form').find(f=>f.props.className==='cash-dialog');
await act(async()=>button('離桌（未經帳房）').props.onClick());assert.ok(cashForm(),'opens the cash-out dialog');
await act(async()=>button('取消').props.onClick());assert.ok(!cashForm());assert.equal(tables[0].seats[0].status,'seated','cancel keeps the player seated');
await act(async()=>{button('Cash Out Request').props.onClick();await flush()});assert.ok(tables[0].seats[0].cashoutAsked);
await act(async()=>button('離桌（未經帳房）').props.onClick());
const cashInput=()=>app.root.findAllByType('input').find(i=>i.props.className==='cash-input');
await act(async()=>cashInput().props.onChange({target:{value:'4,000'}}));
await act(async()=>{cashForm().props.onSubmit({preventDefault(){}});await flush()});
assert.equal(tables[0].seats[0].cashoutAsked,null,'the request goes with the player');assert.equal(tables[0].seats[0].status,'idle');assert.equal(tables[0].sessions[0].buyInAmount,2500);assert.equal(tables[0].sessions[0].cashOutAmount,4000);
// Everyone gone: Reset works.
global.document={createElement:()=>({click(){}}),body:{appendChild(){},removeChild(){}}};
await act(async()=>{button('Reset 本桌（匯出後清除）').props.onClick();await flush()});assert.equal(tables[0].sessions.length,0,'reset after everyone left');
app.unmount();console.log('PASS: reset blocked while seated, cage pop-up seating, later + reopen, no seat/leave/+chips, rest/back, change seat, cash out request (clock stops), change level, leave without cage');})().catch(e=>{console.error(e);process.exit(1)});
