const assert = require('node:assert/strict');

const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:3070';
const username = `visual_${Date.now()}`;
const password = 'test123456';

async function request(path, { token, method = 'GET', body } = {}) {
  const response = await fetch(base + path, {
    method,
    headers:{ ...(token ? { Authorization:`Bearer ${token}` } : {}), ...(body ? { 'Content-Type':'application/json' } : {}) },
    body:body ? JSON.stringify(body) : undefined
  });
  const payload = await response.json();
  return { status:response.status, data:payload.data, message:payload.message };
}

async function main() {
  assert.equal((await request('/api/user/register', { method:'POST', body:{ username, password, confirmPassword:password } })).status, 201);
  const login = await request('/api/user/login', { method:'POST', body:{ username, password } });
  const token = login.data.token;
  const post = await request('/api/posts', { token, method:'POST', body:{
    workType:'artwork', workTitle:'山水初评测试', content:'请点评画面构图',
    images:['/ai-community/lotus-pond.webp'], helpTopics:['构图']
  } });
  assert.equal(post.status, 201);
  const id = post.data.id;
  const detail = await request(`/api/posts/${id}`, { token });
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.data.visualReviews, []);
  const endpoint = `/api/posts/${id}/visual-review`;
  assert.equal((await request(endpoint, { token, method:'POST', body:{ versionNumber:1, dimensions:['构图'] } })).status, 400);
  assert.equal((await request(endpoint, { token, method:'POST', body:{ consent:true, versionNumber:1, dimensions:['未知'] } })).status, 400);
  assert.equal((await request(endpoint, { token, method:'POST', body:{ consent:true, versionNumber:2, dimensions:['构图'] } })).status, 404);
  if (!process.env.DASHSCOPE_API_KEY) {
    const unconfigured = await request(endpoint, { token, method:'POST', body:{ consent:true, versionNumber:1, dimensions:['构图'] } });
    assert.equal(unconfigured.status, 422);
    assert.match(unconfigured.message, /DASHSCOPE_API_KEY/);
  }
  console.log('画面初评接口权限、参数和缺少模型配置的提示测试通过');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
