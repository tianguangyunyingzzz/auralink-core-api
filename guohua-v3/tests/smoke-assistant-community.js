const assert = require('node:assert/strict');

const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const username = `fusion_${Date.now()}`;
const password = 'FusionTest123!';

async function request(path, { token, ...options } = {}) {
  const headers = { 'Content-Type':'application/json', ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${base}${path}`, { ...options, headers });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${path}: ${body.message || body.error || response.status}`);
  return body;
}

async function main() {
  await request('/api/user/register', {
    method:'POST',
    body:JSON.stringify({ username, password, confirmPassword:password, email:'' })
  });
  const login = await request('/api/user/login', {
    method:'POST',
    body:JSON.stringify({ username, password })
  });
  const token = login.data.token;
  assert.ok(token, '登录后应返回 JWT');

  const models = await request('/api/assistant/models', { token });
  assert.ok(Array.isArray(models.models) && models.models.length > 0, '助手应返回模型列表');

  const record = await request('/api/assistant/creation-records', {
    token,
    method:'POST',
    body:JSON.stringify({ record:{
      id:'smoke:1', sessionId:'smoke', sessionTitle:'融合测试', turn:1,
      startedAt:new Date().toISOString(), completedAt:new Date().toISOString(),
      inputMode:'text', question:'测试问题', answer:'测试回答',
      modelId:'test', modelLabel:'测试模型', imageNames:[], sources:[]
    } })
  });
  assert.equal(record.dataset.summary.totalTurns, 1, '创作记录应绑定当前用户');

  const created = await request('/api/integration/handoffs', {
    token,
    method:'POST',
    body:JSON.stringify({ target:'assistant', sourceType:'community_post', payload:{ content:'测试作品' } })
  });
  const handoff = await request(`/api/integration/handoffs/${created.data.id}`, { token });
  assert.equal(handoff.data.target, 'assistant');
  assert.equal(handoff.data.payload.content, '测试作品');

  console.log('助手与社区融合冒烟测试通过');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
