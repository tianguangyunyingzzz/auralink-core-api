const sharp = require('sharp');
const WebSocket = require('ws');

const base = process.env.TEST_BASE_URL || 'http://localhost:3100';
const suffix = Date.now().toString(36);

async function request(path, { token, method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(base + path, {
    method,
    headers:{ ...(body && !Buffer.isBuffer(body) ? { 'Content-Type':'application/json' } : {}), ...(token ? { Authorization:`Bearer ${token}` } : {}), ...headers },
    body:body && !Buffer.isBuffer(body) ? JSON.stringify(body) : body
  });
  const result = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${result.error?.code || response.status} ${result.error?.message || result.message}`);
  return result.data;
}
async function createUser(name) {
  await request('/api/user/register', { method:'POST', body:{ username:name, password:'test123456', confirmPassword:'test123456' } });
  const login = await request('/api/user/login', { method:'POST', body:{ username:name, password:'test123456' } });
  return login;
}
async function waitForEvent(token, roomId, trigger) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(base.replace(/^http/, 'ws') + `/ws?token=${encodeURIComponent(token)}`);
    const timer = setTimeout(() => { ws.close(); reject(new Error('WebSocket event timeout')); }, 5000);
    ws.on('open', () => ws.send(JSON.stringify({ type:'room.subscribe', roomId })));
    ws.on('message', async raw => {
      const event = JSON.parse(raw.toString());
      if (event.eventType === 'room.subscribed') await trigger();
      if (event.eventType === 'chat.message.created') { clearTimeout(timer); ws.close(); resolve(event); }
    });
    ws.on('error', reject);
  });
}

(async () => {
  const owner = await createUser(`owner_${suffix}`);
  const member = await createUser(`member_${suffix}`);
  const room = await request('/api/v2/rooms', { token:owner.token, method:'POST', body:{ name:'烟岚共赏', description:'自动化测试房间', visibility:'public', memberLimit:10 } });
  const publicRooms = await request('/api/v2/rooms/public');
  if (!publicRooms.items.some(item => item.id === room.id)) throw new Error('Public room missing');
  await request(`/api/v2/rooms/${room.id}/join`, { token:member.token, method:'POST', body:{} });
  await request(`/api/v2/rooms/${room.id}/members/${member.user.id}/role`, { token:owner.token, method:'PATCH', body:{ role:'member' } });

  const event = await waitForEvent(owner.token, room.id, () => request(`/api/v2/rooms/${room.id}/messages`, { token:member.token, method:'POST', body:{ content:'同看一幅画。' } }));
  if (event.data.content !== '同看一幅画。') throw new Error('WebSocket payload mismatch');

  const image = await sharp({ create:{ width:800, height:600, channels:3, background:'#e8dfcf' } }).png().toBuffer();
  const asset = await request('/api/v2/artwork-assets', { token:owner.token, method:'POST', body:image, headers:{ 'Content-Type':'image/png', 'X-File-Name':encodeURIComponent('测试国画.png') } });
  const session = await request(`/api/v2/rooms/${room.id}/artwork-sessions`, { token:owner.token, method:'POST', body:{ assetId:asset.id, title:'测试国画' } });
  const aiWithoutKey = await fetch(base + `/api/v2/rooms/${room.id}/artwork-sessions/${session.id}/ai-critiques`, { method:'POST', headers:{ Authorization:`Bearer ${member.token}`, 'Content-Type':'application/json' }, body:JSON.stringify({ shapeType:'rectangle', geometry:{ x:.1, y:.1, width:.3, height:.25 }, consent:true }) });
  const aiWithoutKeyBody = await aiWithoutKey.json();
  if (aiWithoutKey.status !== 400 || aiWithoutKeyBody.error?.code !== 'DEEPSEEK_KEY_REQUIRED') throw new Error('AI critique credential validation failed');
  const annotation = await request(`/api/v2/rooms/${room.id}/artwork-sessions/${session.id}/annotations`, { token:member.token, method:'POST', body:{ shapeType:'rectangle', geometry:{ x:.1, y:.1, width:.3, height:.25 }, content:'山势由近及远。' } });
  await request(`/api/v2/rooms/${room.id}/artwork-sessions/${session.id}/annotations`, { token:member.token, method:'POST', body:{ shapeType:'ellipse', geometry:{ x:.5, y:.2, width:.2, height:.3 }, content:'圆形区域点评。' } });
  await request(`/api/v2/rooms/${room.id}/artwork-sessions/${session.id}/annotations`, { token:member.token, method:'POST', body:{ shapeType:'freehand', geometry:{ x:.2, y:.6, width:.2, height:.2, points:[{x:.2,y:.6},{x:.4,y:.62},{x:.35,y:.8},{x:.22,y:.75}] }, content:'自由套索区域点评。' } });
  const updated = await request(`/api/v2/annotations/${annotation.id}`, { token:member.token, method:'PATCH', body:{ version:annotation.version, content:'山势由近及远，层次清晰。' } });
  if (updated.version !== 2) throw new Error('Annotation version not incremented');
  await request(`/api/v2/annotations/${annotation.id}/hide`, { token:member.token, method:'POST', body:{} });
  await request(`/api/v2/annotations/${annotation.id}/restore`, { token:member.token, method:'POST', body:{} });
  const drawing = await request(`/api/v2/rooms/${room.id}/artwork-sessions/${session.id}/drawings`, { token:member.token, method:'POST', body:{ strokes:[{ brush:'ink', tipMode:'auto', color:'#b44b3e', width:8, opacity:.8, points:[{x:.1,y:.2,p:.3},{x:.2,y:.25,p:.7},{x:.3,y:.3,p:.5}] },{ brush:'dry', color:'#24342d', width:5, opacity:.6, points:[{x:.4,y:.5,p:.5},{x:.5,y:.55,p:.5}] }] } });
  await request(`/api/v2/drawings/${drawing.id}/hide`, { token:member.token, method:'POST', body:{} });
  await request(`/api/v2/drawings/${drawing.id}/restore`, { token:member.token, method:'POST', body:{} });
  const removableDrawing = await request(`/api/v2/rooms/${room.id}/artwork-sessions/${session.id}/drawings`, { token:member.token, method:'POST', body:{ strokes:[{ brush:'liner', color:'#557866', width:3, opacity:1, points:[{x:.6,y:.6,p:.5},{x:.7,y:.7,p:.5}] }] } });
  await request(`/api/v2/drawings/${removableDrawing.id}`, { token:owner.token, method:'DELETE', body:{ reason:'自动化测试删除' } });

  await request(`/api/v2/rooms/${room.id}/members/${member.user.id}/mute`, { token:owner.token, method:'POST', body:{ minutes:5 } });
  const mutedResponse = await fetch(base + `/api/v2/rooms/${room.id}/messages`, { method:'POST', headers:{ Authorization:`Bearer ${member.token}`, 'Content-Type':'application/json' }, body:JSON.stringify({ content:'不应发送成功' }) });
  if (mutedResponse.status !== 403) throw new Error('Muted member could still chat');
  await request(`/api/v2/rooms/${room.id}/members/${member.user.id}/mute`, { token:owner.token, method:'DELETE', body:{} });

  const transfer = await request(`/api/v2/rooms/${room.id}/ownership-transfers`, { token:owner.token, method:'POST', body:{ userId:member.user.id } });
  await request(`/api/v2/rooms/${room.id}/ownership-transfers/${transfer.id}/accept`, { token:member.token, method:'POST', body:{} });
  await request(`/api/v2/rooms/${room.id}/end`, { token:member.token, method:'POST', body:{} });
  await request(`/api/v2/rooms/${room.id}/reopen`, { token:member.token, method:'POST', body:{} });
  const snapshot = await request(`/api/v2/rooms/${room.id}/snapshot`, { token:member.token });
  if (snapshot.annotations.length !== 3 || snapshot.drawings.length !== 1 || snapshot.messages.length !== 1 || snapshot.room.owner.id !== member.user.id) throw new Error('Final snapshot mismatch');

  await request(`/api/v2/rooms/${room.id}/members/${owner.user.id}`, { token:member.token, method:'DELETE', body:{} });
  const blocked = await fetch(base + `/api/v2/rooms/${room.id}/join`, { method:'POST', headers:{ Authorization:`Bearer ${owner.token}`, 'Content-Type':'application/json' }, body:'{}' });
  if (blocked.status !== 403) throw new Error('Removed member rejoined before 72 hours');

  const privateRoom = await request('/api/v2/rooms', { token:member.token, method:'POST', body:{ name:'私密研画', visibility:'private', memberLimit:10, allowMemberInvites:true } });
  const invitation = await request(`/api/v2/rooms/${privateRoom.id}/invitation`, { token:member.token });
  const third = await createUser(`guest_${suffix}`);
  const joinedPrivate = await request(`/api/v2/room-invitations/${invitation.code}/join`, { token:third.token, method:'POST', body:{} });
  if (joinedPrivate.myMembership.role !== 'visitor') throw new Error('Private invitation should create visitor membership');
  console.log(JSON.stringify({ ok:true, roomId:room.id, assetId:asset.id, annotationId:annotation.id }, null, 2));
})().catch(error => { console.error(error); process.exit(1); });
