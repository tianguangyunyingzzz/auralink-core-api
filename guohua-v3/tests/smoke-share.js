const sharp=require('sharp');
const WebSocket=require('ws');
const base=process.env.TEST_BASE_URL||'http://127.0.0.1:3106';
const suffix=Date.now().toString(36);
async function request(path,{token,method='GET',body,contentType}={}){
  const binary=Buffer.isBuffer(body);const response=await fetch(base+path,{method,headers:{...(token?{Authorization:`Bearer ${token}`}:{}) ,...(body!==undefined?{'Content-Type':contentType||(binary?'image/png':'application/json')}:{})},body:body===undefined?undefined:binary?body:JSON.stringify(body)});
  const json=await response.json();return {status:response.status,data:json.data,message:json.message};
}
async function ok(path,options){const value=await request(path,options);if(value.status>=400)throw new Error(`${options?.method||'GET'} ${path}: ${value.status} ${value.message}`);return value.data;}
async function user(prefix){const username=`${prefix}_${suffix}`.slice(0,20);await ok('/api/user/register',{method:'POST',body:{username,password:'test123456',confirmPassword:'test123456'}});const login=await ok('/api/user/login',{method:'POST',body:{username,password:'test123456'}});return {id:login.user.id,token:login.token};}
function connect(token,roomId){return new Promise((resolve,reject)=>{const ws=new WebSocket(base.replace(/^http/,'ws')+`/ws?token=${encodeURIComponent(token)}`);ws.once('error',reject);ws.once('open',()=>{ws.send(JSON.stringify({type:'room.subscribe',roomId}));resolve(ws);});});}
function waitEvent(ws,name,timeout=3000,predicate=()=>true){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{ws.off('message',onMessage);reject(new Error(`No ${name} event`));},timeout);function onMessage(raw){const message=JSON.parse(raw.toString());if(message.eventType===name&&predicate(message)){clearTimeout(timer);ws.off('message',onMessage);resolve(message);}}ws.on('message',onMessage);});}
(async()=>{
  const owner=await user('share_owner'),member=await user('share_member'),visitor=await user('share_visitor');
  const room=await ok('/api/v2/rooms',{token:owner.token,method:'POST',body:{name:'共享视角测试',visibility:'public'}});
  await ok(`/api/v2/rooms/${room.id}/join`,{token:member.token,method:'POST',body:{}});
  await ok(`/api/v2/rooms/${room.id}/join`,{token:visitor.token,method:'POST',body:{}});
  const image=await sharp({create:{width:300,height:200,channels:3,background:'#e2d6c0'}}).png().toBuffer();
  const asset=await ok('/api/v2/artwork-assets',{token:owner.token,method:'POST',body:image});
  const session=await ok(`/api/v2/rooms/${room.id}/artwork-sessions`,{token:owner.token,method:'POST',body:{assetId:asset.id,title:'山水'}});
  await ok(`/api/v2/rooms/${room.id}/members/${member.id}/role`,{token:owner.token,method:'PATCH',body:{role:'member'}});
  if((await request(`/api/v2/rooms/${room.id}/share/request`,{token:visitor.token,method:'POST',body:{}})).status!==403)throw new Error('Visitor requested sharing');
  await ok(`/api/v2/rooms/${room.id}/share/request`,{token:member.token,method:'POST',body:{}});
  if(!(await ok(`/api/v2/rooms/${room.id}/share`,{token:owner.token})).requests.some(item=>item.userId===member.id))throw new Error('Owner cannot see request');
  const ownerSocket=await connect(owner.token,room.id),memberSocket=await connect(member.token,room.id);
  const started=await ok(`/api/v2/rooms/${room.id}/share/approve`,{token:owner.token,method:'POST',body:{userId:member.id}});
  if(started.presenterId!==member.id)throw new Error('Wrong presenter');
  if((await request(`/api/v2/rooms/${room.id}/share/start`,{token:owner.token,method:'POST',body:{}})).status!==409)throw new Error('Concurrent presenter allowed');
  if((await request(`/api/v2/rooms/${room.id}/artwork-sessions/${session.id}/drawings`,{token:owner.token,method:'POST',body:{strokes:[]}})).status!==409)throw new Error('Ordinary drawing allowed during sharing');
  const viewportEvent=waitEvent(ownerSocket,'share.viewport');memberSocket.send(JSON.stringify({type:'share.viewport',viewport:{scale:1.4,panX:.1,panY:-.05}}));await viewportEvent;
  const geometry={x:.1,y:.12,width:.3,height:.25};
  if((await request(`/api/v2/rooms/${room.id}/artwork-sessions/${session.id}/annotations`,{token:owner.token,method:'POST',body:{shapeType:'rectangle',geometry,content:'观众不能在共享期间发表标注'}})).status!==403)throw new Error('Viewer published an annotation during sharing');
  const previewEvent=waitEvent(ownerSocket,'share.annotation.preview');memberSocket.send(JSON.stringify({type:'share.annotation.preview',preview:{shapeType:'rectangle',geometry}}));if((await previewEvent).data.preview.geometry.x!==geometry.x)throw new Error('Annotation selection preview was not shared');
  const createdEvent=waitEvent(ownerSocket,'annotation.created');const annotation=await ok(`/api/v2/rooms/${room.id}/artwork-sessions/${session.id}/annotations`,{token:member.token,method:'POST',body:{shapeType:'rectangle',geometry,content:'共享者发表的作品点评'}});if((await createdEvent).data.id!==annotation.id)throw new Error('Shared annotation was not broadcast');
  const selectedEvent=waitEvent(ownerSocket,'share.annotation');memberSocket.send(JSON.stringify({type:'share.annotation',annotationId:annotation.id}));if((await selectedEvent).data.annotationId!==annotation.id)throw new Error('Selected annotation was not shared');
  const clearedSelection=waitEvent(memberSocket,'share.annotation',3000,event=>event.data.annotationId===null);await ok(`/api/v2/annotations/${annotation.id}/hide`,{token:owner.token,method:'POST',body:{}});await clearedSelection;
  await ok(`/api/v2/annotations/${annotation.id}/restore`,{token:owner.token,method:'POST',body:{}});
  const stroke={brush:'liner',color:'#a14137',width:5,opacity:.8,tipMode:'fixed',clientId:`stroke-${suffix}`,points:[{x:.1,y:.2,p:.5},{x:.3,y:.4,p:.5}]};
  const strokeEvent=waitEvent(ownerSocket,'share.stroke.complete');memberSocket.send(JSON.stringify({type:'share.stroke.complete',stroke}));await strokeEvent;
  const repeatedStroke=waitEvent(memberSocket,'share.stroke.complete');memberSocket.send(JSON.stringify({type:'share.stroke.complete',stroke}));if((await repeatedStroke).data.strokeCount!==1)throw new Error('A retried stroke was saved twice');
  const rejectedStroke=waitEvent(memberSocket,'share.stroke.rejected');memberSocket.send(JSON.stringify({type:'share.stroke.complete',stroke:{...stroke,clientId:`invalid-${suffix}`,points:Array.from({length:301},()=>({x:.2,y:.2,p:.5}))}}));if((await rejectedStroke).data.clientId!==`invalid-${suffix}`)throw new Error('Rejected stroke was not acknowledged');
  const snapshot=await ok(`/api/v2/rooms/${room.id}/snapshot`,{token:owner.token});if(snapshot.share?.strokes.length!==1||snapshot.share.viewport.scale!==1.4)throw new Error('Live share snapshot incomplete');
  ownerSocket.send(JSON.stringify({type:'share.stroke.undo'}));
  await new Promise(resolve=>setTimeout(resolve,100));
  if((await ok(`/api/v2/rooms/${room.id}/snapshot`,{token:owner.token})).share.strokes.length!==1)throw new Error('Non-presenter erased a stroke');
  const undoEvent=waitEvent(ownerSocket,'share.stroke.undone');memberSocket.send(JSON.stringify({type:'share.stroke.undo'}));
  if((await undoEvent).data.strokeCount!==0)throw new Error('Undo did not remove the latest stroke');
  if((await ok(`/api/v2/rooms/${room.id}/snapshot`,{token:owner.token})).share.strokes.length!==0)throw new Error('Undone stroke remains in persisted live state');
  const replacementEvent=waitEvent(ownerSocket,'share.stroke.complete');memberSocket.send(JSON.stringify({type:'share.stroke.complete',stroke}));await replacementEvent;
  const secondEvent=waitEvent(ownerSocket,'share.stroke.complete');memberSocket.send(JSON.stringify({type:'share.stroke.complete',stroke:{...stroke,clientId:`stroke-second-${suffix}`}}));await secondEvent;
  ownerSocket.send(JSON.stringify({type:'share.stroke.clear'}));
  await new Promise(resolve=>setTimeout(resolve,100));
  if((await ok(`/api/v2/rooms/${room.id}/snapshot`,{token:owner.token})).share.strokes.length!==2)throw new Error('Non-presenter cleared shared draft');
  const clearEvent=waitEvent(ownerSocket,'share.stroke.cleared');memberSocket.send(JSON.stringify({type:'share.stroke.clear'}));await clearEvent;
  if((await ok(`/api/v2/rooms/${room.id}/snapshot`,{token:owner.token})).share.strokes.length!==0)throw new Error('Shared draft was not cleared');
  const finalEvent=waitEvent(ownerSocket,'share.stroke.complete');memberSocket.send(JSON.stringify({type:'share.stroke.complete',stroke}));await finalEvent;
  const stopped=await ok(`/api/v2/rooms/${room.id}/share/stop`,{token:owner.token,method:'POST',body:{}});if(stopped.strokeCount!==1||!stopped.drawingId)throw new Error('Share did not save drawing');
  const savedAnnotations=await ok(`/api/v2/rooms/${room.id}/artwork-sessions/${session.id}/annotations`,{token:owner.token});if(!savedAnnotations.items.some(item=>item.id===annotation.id))throw new Error('Shared annotation did not persist after sharing ended');
  const drawings=await ok(`/api/v2/rooms/${room.id}/artwork-sessions/${session.id}/drawings`,{token:owner.token});if(!drawings.items.some(item=>item.id===stopped.drawingId&&item.strokes.length===1))throw new Error('Saved drawing group missing');
  await ok(`/api/v2/rooms/${room.id}/share/start`,{token:owner.token,method:'POST',body:{}});
  const anotherStroke=waitEvent(memberSocket,'share.stroke.complete');ownerSocket.send(JSON.stringify({type:'share.stroke.complete',stroke}));await anotherStroke;
  const disconnected=waitEvent(memberSocket,'share.ended',14000);ownerSocket.close();await disconnected;
  const afterDisconnect=await ok(`/api/v2/rooms/${room.id}/snapshot`,{token:member.token});if(afterDisconnect.share)throw new Error('Disconnected presenter left share active');
  memberSocket.close();console.log(JSON.stringify({ok:true,roomId:room.id,drawingId:stopped.drawingId,strokeCount:stopped.strokeCount,disconnectSaved:true},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
