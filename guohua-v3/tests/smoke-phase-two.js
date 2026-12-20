const assert = require('node:assert/strict');

const base=process.env.TEST_BASE_URL||'http://127.0.0.1:3078';
const password='PhaseTwo123!';
const stamp=Date.now();
const ownerName=`case_${stamp}`.slice(0,20);
const expertName=`expert_${stamp}`.slice(0,20);
const adminUsername=process.env.TEST_ADMIN_USERNAME||'admin';
const adminPassword=process.env.TEST_ADMIN_PASSWORD||'admin123456';

async function request(path,{token,...options}={}){
  const headers={'Content-Type':'application/json',...(options.headers||{})};if(token)headers.Authorization=`Bearer ${token}`;
  const response=await fetch(`${base}${path}`,{...options,headers});const body=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(`${path}: ${body.message||body.error?.message||response.status}`);return body;
}

async function registerAndLogin(username){
  await request('/api/user/register',{method:'POST',body:JSON.stringify({username,password,confirmPassword:password})});
  return (await request('/api/user/login',{method:'POST',body:JSON.stringify({username,password})})).data;
}

async function main(){
  const owner=await registerAndLogin(ownerName);const expert=await registerAndLogin(expertName);
  const admin=(await request('/api/user/login',{method:'POST',body:JSON.stringify({username:adminUsername,password:adminPassword})})).data;
  await request(`/api/admin/users/${expert.user.id}/expert`,{token:admin.token,method:'PATCH',body:JSON.stringify({verified:true})});

  const post=(await request('/api/posts',{token:owner.token,method:'POST',body:JSON.stringify({workType:'artwork',workTitle:'秋山复盘测试',creationStage:'创作',creationGoal:'改善主峰与留白的关系',helpTopics:['构图','笔墨'],content:'希望通过点评完成一次修改闭环。',images:['/ai-community/lotus-pond.webp'],tags:['阶段二测试']})})).data;
  const critique=(await request(`/api/posts/${post.id}/comments`,{token:expert.token,method:'POST',body:JSON.stringify({content:'主峰位置明确，但右侧留白略显封闭。',dimension:'构图',suggestion:'减弱右侧近景墨色，打开水面呼吸空间。'})})).data;
  await request(`/api/comments/${critique.id}/adopt`,{token:owner.token,method:'POST',body:'{}'});
  const afterAdopt=(await request('/api/user/profile',{token:expert.token})).data;
  assert.equal(afterAdopt.professionalContribution,5);
  assert.equal((await request('/api/coins/wallet',{token:expert.token})).data.balance,12);

  const tasks=(await request(`/api/posts/${post.id}/tasks/generate`,{token:owner.token,method:'POST',body:'{}'})).data;
  await request(`/api/artwork-tasks/${tasks[0].id}`,{token:owner.token,method:'PATCH',body:JSON.stringify({status:'done'})});
  const revision=(await request(`/api/posts/${post.id}/revisions`,{token:owner.token,method:'POST',body:JSON.stringify({images:['/ai-community/rain-bamboo.webp'],note:'减弱近景墨色并扩大留白',authorReflection:'主体与水面的呼吸关系更清晰。'})})).data;
  await request(`/api/posts/${post.id}/revisions/${revision.id}/request-review`,{token:owner.token,method:'POST',body:'{}'});
  await request(`/api/posts/${post.id}/comments`,{token:expert.token,method:'POST',body:JSON.stringify({revisionId:revision.id,content:'新版本的留白已经打开，主峰更集中。',dimension:'构图',suggestion:'可继续控制远山与主峰的墨色级差。'})});
  const afterReview=(await request('/api/user/profile',{token:expert.token})).data;
  assert.equal(afterReview.professionalContribution,8);
  assert.equal((await request('/api/coins/wallet',{token:expert.token})).data.balance,14);

  const completed=await request(`/api/posts/${post.id}/workflow`,{token:owner.token,method:'PATCH',body:JSON.stringify({status:'completed',modificationPlan:'本轮修改完成'})});
  assert.ok(completed.message.includes('案例知识卡'));
  let detail=(await request(`/api/posts/${post.id}`,{token:owner.token})).data;
  assert.equal(detail.caseCard.status,'draft');
  assert.ok(detail.caseCard.lessons.length>0);
  await request(`/api/posts/${post.id}/case-card`,{token:owner.token,method:'PATCH',body:JSON.stringify({status:'published'})});
  detail=(await request(`/api/posts/${post.id}`,{token:owner.token})).data;
  assert.equal(detail.caseCard.status,'published');
  assert.equal((await request('/api/user/profile',{token:owner.token})).data.professionalContribution,4);
  assert.equal((await request('/api/coins/wallet',{token:owner.token})).data.balance,13);

  const completePath = '/api/posts/' + post.id + '/complete';
  await assert.rejects(request(completePath,{token:expert.token,method:'POST',body:'{}'}), /只有作者/);
  const retry = await request(completePath,{token:owner.token,method:'POST',body:'{}'});
  assert.equal(retry.data.id, detail.caseCard.id);
  assert.equal((await request('/api/coins/wallet',{token:owner.token})).data.balance,13);

  const cases=(await request('/api/cases?dimension=%E6%9E%84%E5%9B%BE',{token:owner.token})).data;
  assert.ok(cases.items.some(item=>item.postId===post.id));
  const issues=(await request('/api/knowledge/common-issues',{token:owner.token})).data;
  assert.ok(issues.caseCount>=1);
  assert.ok(issues.dimensions.some(item=>item.name==='构图'));
  console.log('第二阶段案例知识与专业贡献冒烟测试通过');
}

main().catch(error=>{console.error(error);process.exitCode=1;});
