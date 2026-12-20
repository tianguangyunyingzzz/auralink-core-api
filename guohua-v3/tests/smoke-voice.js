const assert = require('node:assert/strict');
const WebSocket = require('ws');
const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:3110';
const suffix = Date.now().toString(36);

async function api(path, token, method='GET', body) {
  const response = await fetch(base+path, {method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  const json = await response.json();
  if(!response.ok)throw new Error(`${method} ${path}: ${response.status} ${json.error?.message || json.message}`);
  return json.data;
}
async function user(index) {
  const username=`voice_${index}_${suffix}`.slice(0,20);
  await api('/api/user/register',null,'POST',{username,password:'test123456',confirmPassword:'test123456'});
  const login=await api('/api/user/login',null,'POST',{username,password:'test123456'});
  return {id:login.user.id,token:login.token};
}
function wait(ws,eventType,predicate=()=>true,timeout=3000) {
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{ws.off('message',listener);reject(new Error(`Timed out: ${eventType}`));},timeout);
    function listener(raw){const event=JSON.parse(raw.toString());if(event.eventType===eventType&&predicate(event)){clearTimeout(timer);ws.off('message',listener);resolve(event);}}
    ws.on('message',listener);
  });
}
async function connect(token,roomId) {
  const ws=new WebSocket(base.replace(/^http/,'ws')+`/ws?token=${encodeURIComponent(token)}`);
  await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});
  const subscribed=wait(ws,'room.subscribed');ws.send(JSON.stringify({type:'room.subscribe',roomId}));await subscribed;
  const roster=wait(ws,'voice.roster');ws.send(JSON.stringify({type:'voice.join'}));const event=await roster;
  return {ws,peerId:event.data.selfId};
}
(async()=>{
  const users=await Promise.all(Array.from({length:8},(_,index)=>user(index)));
  const room=await api('/api/v2/rooms',users[0].token,'POST',{name:'语音回归测试',visibility:'public'});
  for(const person of users.slice(1))await api(`/api/v2/rooms/${room.id}/join`,person.token,'POST',{});
  for(const person of users.slice(1,7))await api(`/api/v2/rooms/${room.id}/members/${person.id}/role`,users[0].token,'PATCH',{role:'member'});
  const peers=[];
  try {
    for(const person of users)peers.push(await connect(person.token,room.id));
    const visitorError=wait(peers[7].ws,'voice.error');peers[7].ws.send(JSON.stringify({type:'voice.start'}));assert.match((await visitorError).data.message,/访客/);
    for(let index=0;index<6;index++){const started=wait(peers[index].ws,'voice.updated',event=>event.data.peerId===peers[index].peerId&&event.data.speaking);peers[index].ws.send(JSON.stringify({type:'voice.start'}));await started;}
    const full=wait(peers[6].ws,'voice.error');peers[6].ws.send(JSON.stringify({type:'voice.start'}));assert.match((await full).data.message,/6 人/);
    const signal=wait(peers[1].ws,'voice.signal');peers[0].ws.send(JSON.stringify({type:'voice.signal',to:peers[1].peerId,signal:{type:'offer',sdp:'test-sdp'}}));assert.equal((await signal).data.from,peers[0].peerId);
    const stopped=wait(peers[1].ws,'voice.updated',event=>event.data.peerId===peers[0].peerId&&!event.data.speaking);peers[0].ws.send(JSON.stringify({type:'voice.stop'}));await stopped;
    const newSpeaker=wait(peers[6].ws,'voice.updated',event=>event.data.peerId===peers[6].peerId&&event.data.speaking);peers[6].ws.send(JSON.stringify({type:'voice.start'}));await newSpeaker;
    await assert.rejects(api(`/api/v2/rooms/${room.id}/members/${users[1].id}/voice-stop`,users[2].token,'POST',{}),/403/);
    await assert.rejects(api(`/api/v2/rooms/${room.id}/members/${users[0].id}/voice-stop`,users[0].token,'POST',{}),/400/);
    const ownerStopped=wait(peers[1].ws,'voice.forced_stop',event=>event.data.reason==='owner_stopped');
    const ownerStopBroadcast=wait(peers[2].ws,'voice.updated',event=>event.data.peerId===peers[1].peerId&&!event.data.speaking);
    const stopResult=await api(`/api/v2/rooms/${room.id}/members/${users[1].id}/voice-stop`,users[0].token,'POST',{});
    assert.equal(stopResult.stopped,1);await Promise.all([ownerStopped,ownerStopBroadcast]);
    const reopened=wait(peers[2].ws,'voice.updated',event=>event.data.peerId===peers[1].peerId&&event.data.speaking);
    peers[1].ws.send(JSON.stringify({type:'voice.start'}));await reopened;
    const forced=wait(peers[6].ws,'voice.forced_stop');await api(`/api/v2/rooms/${room.id}/members/${users[6].id}/mute`,users[0].token,'POST',{minutes:1});await forced;
    const ended=wait(peers[1].ws,'voice.room_ended');await api(`/api/v2/rooms/${room.id}/end`,users[0].token,'POST',{});await ended;
    console.log(JSON.stringify({ok:true,roomId:room.id,speakerLimit:6,visitorBlocked:true,signaling:true,ownerCanStopMic:true,ownerStopDoesNotMute:true,muteStopsVoice:true,roomEndStopsVoice:true}));
  } finally {for(const peer of peers)peer.ws.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
