const assert = require('node:assert/strict');

const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:3174';
const password = 'Exhibition123!';
const suffix = Date.now().toString(36);

async function request(path, { token, method = 'GET', body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...(token ? { Authorization:`Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type':'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(`${method} ${path}: ${result.message || response.status}`);
    error.status = response.status;
    throw error;
  }
  return result;
}

async function createUser(prefix) {
  const username = `${prefix}_${suffix}`.slice(0, 20);
  await request('/api/user/register', { method:'POST', body:{ username, password, confirmPassword:password } });
  return (await request('/api/user/login', { method:'POST', body:{ username, password } })).data;
}

async function createArtwork(user, title, image) {
  return (await request('/api/posts', { token:user.token, method:'POST', body:{
    workType:'artwork', workTitle:title, creationStage:'创作', creationGoal:'探索 AI 与水墨语言的结合',
    helpTopics:['构图','意境'], content:`${title}的创作过程与阶段性记录。`, images:[image], tags:['AI创作展']
  } })).data;
}

async function expectStatus(status, operation) {
  let actual = 0;
  try { await operation(); } catch (error) { actual = error.status; }
  assert.equal(actual, status);
}

async function main() {
  const owner = await createUser('ex_owner');
  const curator = await createUser('ex_curator');
  const experts = await Promise.all([createUser('ex_expert1'),createUser('ex_expert2'),createUser('ex_expert3')]);
  const admin = (await request('/api/user/login', { method:'POST', body:{ username:'admin', password:process.env.TEST_ADMIN_PASSWORD || 'admin123456' } })).data;

  const firstPost = await createArtwork(owner, '山岚生成实验', '/ai-community/lotus-pond.webp');
  const firstEntry = (await request('/api/exhibitions/current/entries', { token:owner.token, method:'POST', body:{
    postId:firstPost.id, aiModel:'通义万相', aiDisclosure:'AI负责生成构图草案，作者负责筛选、调整色调与最终表达。'
  } })).data;
  const otherEntries=[];
  for(let index=0;index<9;index++){
    const otherOwner=await createUser(`ex_work${index}`);
    const post=await createArtwork(otherOwner,`雨竹生成实验 ${index+1}`,'/ai-community/rain-bamboo.webp');
    otherEntries.push((await request('/api/exhibitions/current/entries',{token:otherOwner.token,method:'POST',body:{postId:post.id,aiModel:'Stable Diffusion',aiDisclosure:'AI负责提供多个画面方案，作者完成提示设计、取舍与细节修改。'}})).data);
  }
  assert.equal(otherEntries.length,9);

  await expectStatus(409, () => request('/api/exhibitions/current/entries', { token:owner.token, method:'POST', body:{
    postId:firstPost.id, aiModel:'重复', aiDisclosure:'这是一段足够长但不应被允许的重复报名说明。'
  } }));
  await expectStatus(403, () => request(`/api/exhibitions/entries/${firstEntry.id}/support`, { token:owner.token, method:'POST', body:{ amount:1 } }));

  const initial = (await request('/api/exhibitions/current', { token:curator.token })).data;
  assert.equal(initial.wallet.total, 30);
  assert.equal(initial.wallet.remaining, 30);
  assert.ok(initial.leaderboard.every(item=>item.rank===null&&item.tickets===null&&item.finalScore===null));
  const card = (await request('/api/exhibitions/current/card', { token:curator.token })).data.entry;
  assert.ok(card&&card.tickets===null&&card.finalScore===null);
  const supported = (await request(`/api/exhibitions/entries/${firstEntry.id}/support`, { token:curator.token, method:'POST', body:{
    amount:5, reason:'画面层次和水墨气韵结合得较完整，值得进入下一轮专业评审。'
  } })).data;
  assert.equal(supported.wallet.remaining, 25);
  await expectStatus(409, () => request(`/api/exhibitions/entries/${firstEntry.id}/support`, { token:curator.token, method:'POST', body:{ amount:1 } }));
  for(const entry of otherEntries){const skipped=(await request(`/api/exhibitions/entries/${entry.id}/skip`,{token:curator.token,method:'POST',body:{reason:'暂时跳过，保留策展票。'}})).data;assert.equal(skipped.wallet.remaining,25);}

  await expectStatus(403, () => request(`/api/exhibitions/entries/${firstEntry.id}/expert-score`, { token:experts[0].token, method:'POST', body:{ composition:8, brushwork:8, color:8, creativity:9, completion:8 } }));
  const expertComment='构图稳定，虚实层次清楚，人工对生成结果进行了有效筛选与调整，建议继续强化近景笔墨的干湿节奏，让主体与留白之间形成更加自然且具有国画意味的呼吸关系。';
  for(const expert of experts){
    await request(`/api/admin/users/${expert.user.id}/expert`, { token:admin.token, method:'PATCH', body:{ verified:true } });
    const scored=(await request(`/api/exhibitions/entries/${firstEntry.id}/expert-score`,{token:expert.token,method:'POST',body:{composition:8,brushwork:7,color:8,creativity:9,completion:8,comment:expertComment}})).data;
    assert.equal(scored.expertAverage,null);
    assert.equal(scored.myExpertScore.overallScore,80);
  }

  const beforeOwnerCoins = (await request('/api/coins/wallet', { token:owner.token })).data.balance;
  const beforeCuratorCoins=(await request('/api/coins/wallet',{token:curator.token})).data.balance;
  const beforeExpertCoins=await Promise.all(experts.map(async expert=>(await request('/api/coins/wallet',{token:expert.token})).data.balance));
  const settled = (await request('/api/exhibitions/current/settle', { token:admin.token, method:'POST', body:{} })).data;
  assert.equal(settled.winner.id,firstEntry.id);
  assert.equal(settled.winnerReward,20);
  assert.equal(settled.curatorRewardCoins,5);
  assert.equal(settled.expertRewardCoins,15);
  assert.equal((await request('/api/coins/wallet', { token:owner.token })).data.balance, beforeOwnerCoins + 20);
  assert.equal((await request('/api/coins/wallet',{token:curator.token})).data.balance,beforeCuratorCoins+5);
  for(let index=0;index<experts.length;index++)assert.equal((await request('/api/coins/wallet',{token:experts[index].token})).data.balance,beforeExpertCoins[index]+5);
  await expectStatus(409, () => request(`/api/exhibitions/entries/${otherEntries[0].id}/support`, { token:curator.token, method:'POST', body:{ amount:1 } }));

  const nextRound = (await request('/api/exhibitions/rounds', { token:admin.token, method:'POST', body:{ title:'墨韵 AI 创作展 · 测试新一期', days:7 } })).data;
  assert.equal(nextRound.status, 'active');
  const nextWallet = (await request('/api/exhibitions/current', { token:curator.token })).data.wallet;
  assert.equal(nextWallet.total, 33);
  assert.equal(nextWallet.bonus, 3);
  console.log(JSON.stringify({ ok:true, entries:10,winnerReward:20,curatorReward:5,expertRewards:15,nextRoundBonus:3,winnerId:settled.winner.id,nextRoundId:nextRound.id }, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
