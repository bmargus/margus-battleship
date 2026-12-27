const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../server.js'),'utf8');
const NAMES=['Brad','Jarrett','Quinn'];
const fleet=[[0,1,2,3,4],[10,11,12,13],[20,21,22],[30,31,32],[40,41]];
function harness(){
 let handler,now=1700000000000;
 class Clock extends Date{static now(){return now}}
 vm.runInNewContext(source,{
  require:name=>name==='http'?{createServer(fn){handler=fn;return{listen(){}}}}:require(name),
  Date:Clock,URL,process:{env:{}},__dirname:require('node:path').resolve(__dirname,'..')
 });
 let keys={};const room='testroom';
 async function call(name,action,extras={},expected=200){
   const req={url:'/api',async *[Symbol.asyncIterator](){yield JSON.stringify({name,action,room,token:keys[name]||'',...extras})}};
   let result;const res={statusCode:200,setHeader(){},end(v){result=JSON.parse(v)}};
   await handler(req,res);assert.equal(res.statusCode,expected,action+' '+JSON.stringify(result));
   if(result.token)keys[name]=result.token;return result;
 }
 async function join(name){await call(name,'join');return (await call(name,'place',{ships:fleet})).state}
 async function ready(name){return (await call(name,'ready')).state}
 async function start(players){return (await call(players[0],'start',{participants:players})).state}
 async function fire(shooter,target,cell,superShot=false){now+=30000;return (await call(shooter,'fire',{target,cell,super:superShot})).state}
 return {call,join,ready,start,fire,advance:()=>{now+=30000}};
}
for(const pair of [['Brad','Jarrett'],['Brad','Quinn'],['Jarrett','Quinn']]){
 test(pair.join(' + ')+' can start, rotate, win and rematch without third admiral',async()=>{
  const g=harness();for(const n of pair)await g.join(n);
  assert.equal((await g.ready(pair[0])).phase,'setup');
  const early=await g.call(pair[0],'start',{participants:[pair[0]]},400);assert.match(early.error,/At least two/);
  const r=await g.ready(pair[1]);assert.equal(r.phase,'setup','must not auto start while third may be joining');
  assert.deepEqual(r.participants,pair);
  let state=await g.start(pair);assert.deepEqual(state.players.map(p=>p.name),pair);assert.ok(pair.includes(state.turn));
  let first=state.turn,second=pair.find(n=>n!==first);
  state=await g.fire(first,second,99);assert.equal(state.turn,second);assert.equal(state.event.hit,false);
  state=await g.fire(second,first,0);assert.equal(state.turn,second);assert.equal(state.event.hit,true);
  const third=NAMES.find(n=>!pair.includes(n));
  assert.match((await g.call(third,'join',{},400)).error,/underway/);
  g.advance();assert.match((await g.call(second,'fire',{target:third,cell:0},400)).error,/Invalid shot/);
  for(const cell of fleet.flat().slice(1))state=await g.fire(second,first,cell);
  assert.equal(state.phase,'end');assert.equal(state.winner,second);assert.equal(state.players.find(p=>p.name===first).remaining,0);
  const losingView=(await g.call(first,'state')).state;assert.deepEqual(losingView.players.find(p=>p.name===second).ships,fleet);
  state=(await g.call(second,'reset')).state;assert.equal(state.phase,'setup');assert.deepEqual(state.participants,pair);
  assert.ok(state.players.every(p=>!p.ready&&p.remaining===5));
  await g.ready(pair[0]);await g.ready(pair[1]);assert.equal((await g.start(pair)).phase,'play');
 });
}
test('all three can play; rotation skips sunken player and final victory is correct',async()=>{
 const g=harness();for(const n of NAMES){await g.join(n);await g.ready(n)}
 let state=await g.start(NAMES);assert.equal(state.players.length,3);
 const first=state.turn,index=NAMES.indexOf(first),next=NAMES[(index+1)%3],last=NAMES[(index+2)%3];
 state=await g.fire(first,next,99);assert.equal(state.turn,next);
 state=await g.fire(next,first,99);assert.equal(state.turn,last);
 for(const cell of fleet.flat())state=await g.fire(last,first,cell);
 assert.equal(state.phase,'play');assert.equal(state.turn,last);assert.equal(state.players.find(p=>p.name===first).remaining,0);
 state=await g.fire(last,next,98);assert.equal(state.turn,next,'skip eliminated first admiral');
 for(const cell of fleet.flat())state=await g.fire(next,last,cell);
 assert.equal(state.phase,'end');assert.equal(state.winner,next);
});
test('late readiness rejects stale start so a third admiral is never silently omitted',async()=>{
 const g=harness();for(const n of NAMES)await g.join(n);
 await g.ready('Brad');await g.ready('Jarrett');await g.ready('Quinn');
 assert.match((await g.call('Brad','start',{participants:['Brad','Jarrett']},400)).error,/ready admirals changed/);
 assert.equal((await g.start(NAMES)).phase,'play');
});
test('a third seated but not ready may sit out, cannot interfere, and joins the next battle',async()=>{
 const g=harness();for(const n of NAMES)await g.join(n);
 await g.ready('Brad');await g.ready('Jarrett');
 let state=await g.start(['Brad','Jarrett']);
 const spectator=(await g.call('Quinn','state')).state;
 assert.equal(spectator.participating,false);assert.deepEqual(spectator.players.map(p=>p.name),['Brad','Jarrett']);
 assert.match((await g.call('Quinn','ready',{},400)).error,/sitting out/);
 assert.match((await g.call('Quinn','reset',{},400)).error,/sitting out/);
 const winner=state.turn,loser=winner==='Brad'?'Jarrett':'Brad';
 for(const cell of fleet.flat())state=await g.fire(winner,loser,cell);
 assert.equal(state.winner,winner);
 await g.call(winner,'reset');const rejoin=(await g.call('Quinn','state')).state;
 assert.equal(rejoin.participating,true);assert.equal(rejoin.players.length,3);
 await g.ready('Brad');await g.ready('Quinn');
 // Jarrett's unready seat from the previous game doesn't hold up a different pair.
 assert.deepEqual((await g.start(['Brad','Quinn'])).participants,['Brad','Quinn']);
});
test('unready and leave update roster before start',async()=>{
 const g=harness();for(const n of NAMES)await g.join(n);
 await g.ready('Brad');await g.ready('Jarrett');await g.ready('Quinn');
 await g.call('Quinn','unready');await g.call('Quinn','leave');
 assert.deepEqual((await g.start(['Brad','Jarrett'])).participants,['Brad','Jarrett']);
});
test('super torpedo works with two admirals and invalid targets remain prohibited',async()=>{
 const g=harness();for(const n of ['Brad','Quinn']){await g.join(n);await g.ready(n)}
 let state=await g.start(['Brad','Quinn']);const shooter=state.turn,target=shooter==='Brad'?'Quinn':'Brad';
 state=await g.fire(shooter,target,11,true);
 assert.equal(state.event.superShot,true);assert.equal(state.event.cells.length,9);assert.equal(state.event.count,9);
 assert.equal(state.players.find(p=>p.name===shooter).cooldown,5);
 g.advance();assert.match((await g.call(shooter,'fire',{target,cell:55,super:true},400)).error,/recharging/);
 // Wrong player may not fire while the shooter retains the turn.
 assert.match((await g.call(target,'fire',{target:shooter,cell:55},400)).error,/Not your turn/);
});
