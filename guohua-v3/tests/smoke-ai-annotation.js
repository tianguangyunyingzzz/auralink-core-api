const sharp = require('sharp');

const base = process.env.TEST_BASE_URL || 'http://localhost:3101';
const suffix = Date.now().toString(36);

async function request(path, { token, method = 'GET', body, headers = {} } = {}) {
  const isBuffer = Buffer.isBuffer(body);
  const response = await fetch(base + path, {
    method,
    headers:{ ...(!isBuffer && body ? { 'Content-Type':'application/json' } : {}), ...(token ? { Authorization:`Bearer ${token}` } : {}), ...headers },
    body:isBuffer ? body : body ? JSON.stringify(body) : undefined
  });
  const result = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${result.error?.code || response.status} ${result.error?.message || result.message}`);
  return result.data;
}

(async () => {
  const username = `ai_${suffix}`;
  await request('/api/user/register', { method:'POST', body:{ username, password:'test123456', confirmPassword:'test123456' } });
  const login = await request('/api/user/login', { method:'POST', body:{ username, password:'test123456' } });
  const token = login.token;
  const room = await request('/api/v2/rooms', { token, method:'POST', body:{ name:'智能点评测试', visibility:'public', memberLimit:5 } });
  const image = await sharp({ create:{ width:900, height:600, channels:3, background:'#e8e1cf' } }).png().toBuffer();
  const asset = await request('/api/v2/artwork-assets', { token, method:'POST', body:image, headers:{ 'Content-Type':'image/png', 'X-File-Name':encodeURIComponent('测试山水.png') } });
  const session = await request(`/api/v2/rooms/${room.id}/artwork-sessions`, { token, method:'POST', body:{ assetId:asset.id, title:'测试山水' } });
  const geometry = { x:.15, y:.2, width:.35, height:.3 };
  const provider = process.env.TEST_AI_ANNOTATION_PROVIDER || 'deepseek';
  const headers = provider === 'deepseek' ? { 'X-DeepSeek-Key':'sk-test-key-for-mock', 'X-DeepSeek-Model':'deepseek-flash' } : {};
  const endpoint = `/api/v2/rooms/${room.id}/artwork-sessions/${session.id}/ai-critiques`;
  const requestBody = { shapeType:'rectangle', geometry };
  const assert = require('node:assert/strict');
  await assert.rejects(request(endpoint, { token, method:'POST', headers, body:requestBody }), /AI_ARTWORK_CONSENT_REQUIRED/);
  const draft = await request(endpoint, { token, method:'POST', headers, body:{ ...requestBody, consent:true } });
  if (!draft.id || draft.characterCount < 100 || draft.characterCount > 500 || draft.provider !== provider) throw new Error('AI draft output invalid');
  const annotation = await request(`/api/v2/rooms/${room.id}/artwork-sessions/${session.id}/annotations`, { token, method:'POST', body:{ shapeType:'rectangle', geometry, content:draft.content, aiDraftId:draft.id } });
  if (annotation.sourceType !== 'ai_assisted' || annotation.aiMetadata?.draftId !== draft.id) throw new Error('AI annotation metadata missing');
  console.log(JSON.stringify({ ok:true, roomId:room.id, draftId:draft.id, annotationId:annotation.id, characterCount:draft.characterCount }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
