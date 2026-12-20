const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const sharp = require('sharp');
const WebSocket = require('ws');

const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:3110';
const suffix = Date.now().toString(36);
const sockets = new Set();
const socketUrl = token => base.replace(/^http/, 'ws') + `/ws?token=${encodeURIComponent(token)}`;

async function request(path, token, method = 'GET', body) {
  const binary = Buffer.isBuffer(body);
  const response = await fetch(base + path, {
    method,
    headers: { 'Content-Type': binary ? 'image/png' : 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : binary ? body : JSON.stringify(body)
  });
  return { status: response.status, json: await response.json() };
}

async function api(path, token, method = 'GET', body) {
  const result = await request(path, token, method, body);
  assert.ok(result.status < 400, `${method} ${path}: ${result.status} ${JSON.stringify(result.json)}`);
  return result.json.data;
}

async function register(prefix) {
  const username = `${prefix}_${suffix}`.slice(0, 20);
  const body = { username, password: 'AuthTest123!', confirmPassword: 'AuthTest123!' };
  await api('/api/user/register', null, 'POST', body);
  return api('/api/user/login', null, 'POST', body);
}

function waitEvent(ws, eventType, predicate = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.off('message', listener); reject(new Error(`Timed out: ${eventType}`)); }, 3000);
    function listener(raw) {
      const event = JSON.parse(raw.toString());
      if (event.eventType === eventType && predicate(event)) {
        clearTimeout(timer); ws.off('message', listener); resolve(event);
      }
    }
    ws.on('message', listener);
  });
}

function waitClose(ws, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Unauthorized socket remained connected')), timeout);
    ws.once('close', code => { clearTimeout(timer); resolve(code); });
  });
}

async function connect(token, roomId) {
  const ws = new WebSocket(socketUrl(token));
  sockets.add(ws);
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  if (roomId) {
    const subscribed = waitEvent(ws, 'room.subscribed');
    ws.send(JSON.stringify({ type: 'room.subscribe', roomId }));
    await subscribed;
    const roster = waitEvent(ws, 'voice.roster');
    ws.send(JSON.stringify({ type: 'voice.join' }));
    ws.peerId = (await roster).data.selfId;
  }
  return ws;
}

async function rejectsUpgrade(token) {
  const ws = new WebSocket(socketUrl(token));
  sockets.add(ws);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.terminate(); reject(new Error('Unauthorized upgrade was not rejected')); }, 3000);
    ws.on('error', () => {});
    ws.once('open', () => { clearTimeout(timer); reject(new Error('Unauthorized upgrade succeeded')); });
    ws.once('unexpected-response', (req, res) => {
      clearTimeout(timer); res.resume(); ws.terminate(); resolve(res.statusCode);
    });
  });
}

(async () => {
  assert.ok(process.env.TEST_DB_PATH, 'Set TEST_DB_PATH to the isolated test database; this test changes only its newly created users.');
  const db = new DatabaseSync(process.env.TEST_DB_PATH);
  try {
    const owner = await register('auth_owner');
    const presenter = await register('auth_presenter');
    const admin = await api('/api/user/login', null, 'POST', {
      username: process.env.TEST_ADMIN_USERNAME || 'admin',
      password: process.env.TEST_ADMIN_PASSWORD || 'admin123456'
    });
    const room = await api('/api/v2/rooms', owner.token, 'POST', { name: '房间会话授权回归', visibility: 'public' });
    await api(`/api/v2/rooms/${room.id}/join`, presenter.token, 'POST', {});
    await api(`/api/v2/rooms/${room.id}/members/${presenter.user.id}/role`, owner.token, 'PATCH', { role: 'member' });
    const image = await sharp({ create: { width: 100, height: 100, channels: 3, background: '#eee6d6' } }).png().toBuffer();
    const asset = await api('/api/v2/artwork-assets', owner.token, 'POST', image);
    const session = await api(`/api/v2/rooms/${room.id}/artwork-sessions`, owner.token, 'POST', { assetId: asset.id, title: '授权回归作品' });
    const observer = await connect(owner.token, room.id);
    for (const frame of ['null', '[]', '"not an event"', '{']) observer.send(frame);
    const afterInvalidFrames = waitEvent(observer, 'voice.roster');
    observer.send(JSON.stringify({ type: 'voice.join' }));
    await afterInvalidFrames;
    const speaker = await connect(presenter.token, room.id);
    const secondTab = await connect(presenter.token, room.id);
    const unsubscribedTab = await connect(presenter.token);
    await api(`/api/v2/rooms/${room.id}/share/request`, presenter.token, 'POST', {});
    await api(`/api/v2/rooms/${room.id}/share/approve`, owner.token, 'POST', { userId: presenter.user.id });
    const stroke = { brush: 'liner', color: '#a14137', width: 5, opacity: .8, points: [{ x: .1, y: .2 }, { x: .3, y: .4 }] };
    const drawn = waitEvent(observer, 'share.stroke.complete');
    speaker.send(JSON.stringify({ type: 'share.stroke.complete', stroke }));
    await drawn;
    const speaking = waitEvent(observer, 'voice.updated', event => event.data.peerId === speaker.peerId && event.data.speaking);
    speaker.send(JSON.stringify({ type: 'voice.start' }));
    await speaking;

    const ended = waitEvent(observer, 'share.ended');
    const forcedStop = waitEvent(speaker, 'voice.forced_stop');
    const left = waitEvent(observer, 'voice.left', event => event.data.peerId === speaker.peerId);
    const closed = [speaker, secondTab, unsubscribedTab].map(ws => waitClose(ws));
    await api(`/api/admin/users/${presenter.user.id}/status`, admin.token, 'PATCH', { status: 1 });
    const [shareEnd] = await Promise.all([ended, forcedStop, left]);
    assert.deepEqual(await Promise.all(closed), [4401, 4401, 4401]);
    assert.equal((await request('/api/user/profile', presenter.token)).status, 401);
    assert.equal(await rejectsUpgrade(presenter.token), 401);
    const snapshot = await api(`/api/v2/rooms/${room.id}/snapshot`, owner.token);
    assert.equal(snapshot.share, null);
    const drawings = await api(`/api/v2/rooms/${room.id}/artwork-sessions/${session.id}/drawings`, owner.token);
    assert.ok(drawings.items.some(item => item.id === shareEnd.data.drawingId && item.strokes.length === 1));
    assert.equal(observer.readyState, WebSocket.OPEN);
    const ownerSpeaking = waitEvent(observer, 'voice.updated', event => event.data.peerId === observer.peerId && event.data.speaking);
    observer.send(JSON.stringify({ type: 'voice.start' }));
    await ownerSpeaking;
    const roster = waitEvent(observer, 'voice.roster');
    observer.send(JSON.stringify({ type: 'voice.join' }));
    assert.ok((await roster).data.peers.every(peer => peer.userId !== presenter.user.id));

    // Bypass the admin hook to exercise per-message authorization independently.
    await api(`/api/admin/users/${presenter.user.id}/status`, admin.token, 'PATCH', { status: 0 });
    const frameSocket = await connect(presenter.token, room.id);
    db.prepare('UPDATE users SET status=1 WHERE id=?').run(presenter.user.id);
    const frameClosed = waitClose(frameSocket);
    frameSocket.send(JSON.stringify({ type: 'voice.start' }));
    assert.equal(await frameClosed, 4401);

    // An idle socket must also lose access without needing to send another frame.
    await api(`/api/admin/users/${presenter.user.id}/status`, admin.token, 'PATCH', { status: 0 });
    const idleSocket = await connect(presenter.token, room.id);
    db.prepare('UPDATE users SET status=1 WHERE id=?').run(presenter.user.id);
    assert.equal(await waitClose(idleSocket, 35000), 4401);
    assert.equal(observer.readyState, WebSocket.OPEN);
    console.log(JSON.stringify({ ok: true, roomId: room.id, invalidFramesIgnored: true, banClosesAllTabs: true, voiceStopped: true, sharedDrawingSaved: true, reconnectRejected: 401, otherMemberUnaffected: true, perMessageAuthorization: true, idleAuthorization: true }));
  } finally {
    for (const ws of sockets) if (ws.readyState === WebSocket.OPEN) ws.close();
    db.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
