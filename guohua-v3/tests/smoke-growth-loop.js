const assert = require('node:assert/strict');

const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:3073';
const username = `growth_${Date.now()}`.slice(0, 20);
const password = 'GrowthTest123!';
const adminUsername=process.env.TEST_ADMIN_USERNAME||'admin';
const adminPassword=process.env.TEST_ADMIN_PASSWORD||'admin123456';

async function request(path, { token, ...options } = {}) {
  const headers = { 'Content-Type':'application/json', ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${base}${path}`, { ...options, headers });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${path}: ${body.message || response.status}`);
  return body;
}

async function main() {
  await request('/api/user/register', { method:'POST', body:JSON.stringify({ username, password, confirmPassword:password }) });
  const login = await request('/api/user/login', { method:'POST', body:JSON.stringify({ username, password }) });
  const token = login.data.token;
  const created = await request('/api/posts', { token, method:'POST', body:JSON.stringify({
    workType:'artwork', workTitle:'成长测试作品', creationMethod:'临摹', creationProgress:'起稿',
    sourceWork:{title:' 溪山行旅图 ',dynasty:'北宋',artist:'范宽'},
    workDescription:'写意山水，宣纸，34 × 68 厘米', creationGoal:'练习构图层次',
    helpTopics:['构图','笔墨'], content:'希望获得具体修改建议。',
    images:['/ai-community/rain-bamboo.webp','/ai-community/lotus-pond.webp'], imageRoles:['detail','full'], tags:['成长测试']
  }) });
  assert.equal(created.data.workflowStatus, 'seeking_feedback');
  assert.deepEqual(created.data.helpTopics, ['构图','笔墨']);
  const postId = created.data.id;
  const initialDetail = await request(`/api/posts/${postId}`, { token });
  assert.equal(initialDetail.data.analysis.provider, 'local');
  assert.ok(initialDetail.data.analysis.questions.length > 0);
  assert.equal(initialDetail.data.post.creationMethod, '临摹');
  assert.equal(initialDetail.data.post.creationProgress, '起稿');
  assert.deepEqual(initialDetail.data.post.sourceWork, {title:'溪山行旅图',dynasty:'北宋',artist:'范宽'});
  assert.equal(initialDetail.data.post.workDescription, '写意山水，宣纸，34 × 68 厘米');
  assert.deepEqual(initialDetail.data.post.images, ['/ai-community/rain-bamboo.webp','/ai-community/lotus-pond.webp']);
  assert.deepEqual(initialDetail.data.post.imageRoles, ['detail','full']);
  const legacy = await request('/api/posts', { token, method:'POST', body:JSON.stringify({
    workType:'artwork', creationStage:'修改', images:['/ai-community/lotus-pond.webp']
  }) });
  assert.equal(legacy.data.creationStage,'修改');
  assert.equal(legacy.data.creationProgress,'修改');
  assert.deepEqual(legacy.data.imageRoles,['full']);
  const original = await request('/api/posts', {token, method:'POST', body:JSON.stringify({
    workType:'artwork', creationMethod:'原创', images:['/ai-community/lotus-pond.webp'],
    sourceWork:{title:'从临摹分支切换后留在草稿里的值'}
  })});
  assert.equal(original.data.creationMethod,'原创');
  assert.equal(original.data.sourceWork,null);
  const filtered = await request('/api/posts?type=artwork&workflow=seeking_feedback', { token });
  assert.ok(filtered.data.items.some(item => item.id === postId));

  const criticUsername=`critic_${Date.now()}`.slice(0,20);
  await request('/api/user/register', { method:'POST', body:JSON.stringify({username:criticUsername,password,confirmPassword:password}) });
  const criticLogin=await request('/api/user/login',{method:'POST',body:JSON.stringify({username:criticUsername,password})});
  const adminLogin=await request('/api/user/login',{method:'POST',body:JSON.stringify({username:adminUsername,password:adminPassword})});
  await request(`/api/admin/users/${criticLogin.data.user.id}/expert`,{token:adminLogin.data.token,method:'PATCH',body:JSON.stringify({verified:true})});
  const critique=await request(`/api/posts/${postId}/comments`,{token:criticLogin.data.token,method:'POST',body:JSON.stringify({content:'主体与右侧留白关系明确，但远山墨色略抢视线。',dimension:'构图',suggestion:'减弱远山墨色，并保留主体周围的呼吸空间。'})});
  assert.equal(critique.data.commentType,'critique');
  assert.equal(critique.data.dimension,'构图');
  const adopted=await request(`/api/comments/${critique.data.id}/adopt`,{token,method:'POST',body:'{}'});
  assert.equal(adopted.data.adopted,true);
  const generated=await request(`/api/posts/${postId}/tasks/generate`,{token,method:'POST',body:'{}'});
  assert.ok(generated.data.length>0);
  const matched=await request(`/api/posts/${postId}`,{token});
  assert.ok(matched.data.expertMatches.some(item=>item.user.id===criticLogin.data.user.id));
  await request(`/api/posts/${postId}/expert-invitations`,{token,method:'POST',body:JSON.stringify({userId:criticLogin.data.user.id})});
  const finished=await request(`/api/artwork-tasks/${generated.data[0].id}`,{token,method:'PATCH',body:JSON.stringify({status:'done'})});
  assert.equal(finished.data.status,'done');
  const workflow = await request(`/api/posts/${postId}/workflow`, { token, method:'PATCH', body:JSON.stringify({ status:'revising', modificationPlan:'调整主体比例\n减弱远山墨色' }) });
  assert.equal(workflow.data.workflowStatus, 'revising');
  const revision = await request(`/api/posts/${postId}/revisions`, { token, method:'POST', body:JSON.stringify({ images:['/ai-community/rain-bamboo.webp'], note:'完成第一轮修改',authorReflection:'减弱远山后，主体层次更清楚。' }) });
  assert.equal(revision.data.versionNumber, 2);
  assert.equal(revision.data.authorReflection,'减弱远山后，主体层次更清楚。');
  assert.ok(revision.data.comparison.implemented.length>0);
  const compared=await request(`/api/posts/${postId}/revisions/${revision.data.id}/compare`,{token,method:'POST',body:'{}'});
  assert.equal(compared.data.comparison.provider,'local');
  const reviewRequest=await request(`/api/posts/${postId}/revisions/${revision.data.id}/request-review`,{token,method:'POST',body:'{}'});
  assert.equal(reviewRequest.data.reviewStatus,'requested');
  const criticNotifications=await request('/api/notifications',{token:criticLogin.data.token});
  assert.ok(criticNotifications.data.items.some(item=>item.targetId===postId&&item.message.includes('复评')));
  const revisionReview=await request(`/api/posts/${postId}/comments`,{token:criticLogin.data.token,method:'POST',body:JSON.stringify({revisionId:revision.data.id,content:'新版本远山层次已经减弱，主体更加突出。',dimension:'构图',suggestion:'可继续观察近景墨色与主体之间的节奏。'})});
  assert.equal(revisionReview.data.revisionNumber,2);
  const detail = await request(`/api/posts/${postId}`, { token });
  assert.equal(detail.data.revisions.length, 1);
  assert.equal(detail.data.post.revisionCount, 1);
  assert.equal(detail.data.tasks[0].status,'done');
  assert.equal(detail.data.revisions[0].reviewStatus,'completed');

  const room=await request('/api/v2/rooms',{token,method:'POST',body:JSON.stringify({name:'成长作品复评房间',description:`作品档案 #${postId} 第2版复评`,coverUrl:'/ai-community/rain-bamboo.webp',visibility:'public',memberLimit:30,entryPrice:0})});
  assert.equal(room.data.owner.id,login.data.user.id);
  const artworkSource=await fetch(`${base}/ai-community/rain-bamboo.webp`);
  const artworkBytes=await artworkSource.arrayBuffer();
  const assetResponse=await fetch(`${base}/api/v2/artwork-assets`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'image/webp','X-File-Name':encodeURIComponent('成长测试作品-第2版.webp')},body:artworkBytes});
  const asset=await assetResponse.json();
  assert.equal(assetResponse.ok,true,asset.error?.message);
  const roomSession=await request(`/api/v2/rooms/${room.data.id}/artwork-sessions`,{token,method:'POST',body:JSON.stringify({assetId:asset.data.id,title:'成长测试作品·第 2 版',visitorVisible:true})});
  assert.equal(roomSession.data.asset.id,asset.data.id);

  const social=await request('/api/posts',{token,method:'POST',body:JSON.stringify({workType:'discussion',content:'今天试了一张竹石小品，记录一下落墨时的偶然效果。',images:[],tags:['创作日常']})});
  assert.equal(social.data.workType,'discussion');
  assert.equal(social.data.workflowStatus,'sharing');
  const socialDetail=await request(`/api/posts/${social.data.id}`,{token});
  assert.equal(socialDetail.data.analysis,null);
  assert.equal(socialDetail.data.tasks.length,0);
  const socialFeed=await request('/api/posts?type=discussion',{token});
  assert.ok(socialFeed.data.items.some(item=>item.id===social.data.id));
  assert.ok(!socialFeed.data.items.some(item=>item.id===postId));
  console.log('阶段一闭环与自由动态冒烟测试通过');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
