const { DatabaseSync } = require('node:sqlite');

const base=process.env.TEST_BASE_URL||'http://localhost:3102';
const databasePath=process.env.TEST_DB_PATH;
const suffix=Date.now().toString(36);
async function request(path,{token,method='GET',body}={}){const response=await fetch(base+path,{method,headers:{...(token?{Authorization:`Bearer ${token}`}:{}) ,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});const result=await response.json();if(!response.ok){const error=new Error(`${method} ${path}: ${result.message}`);error.status=response.status;throw error;}return result;}
async function user(name){await request('/api/user/register',{method:'POST',body:{username:name,password:'test123456',confirmPassword:'test123456'}});return (await request('/api/user/login',{method:'POST',body:{username:name,password:'test123456'}})).data;}
(async()=>{
  const owner=await user(`owner_${suffix}`),donor=await user(`donor_${suffix}`);
  const wallet=(await request('/api/coins/wallet',{token:donor.token})).data;if(wallet.balance!==10)throw new Error('Initial wallet is not 10');
  const post=(await request('/api/posts',{token:owner.token,method:'POST',body:{content:'墨币测试作品',images:['https://example.com/art.jpg'],tags:['测试']}})).data;
  const first=await request(`/api/posts/${post.id}/coins`,{token:donor.token,method:'POST',body:{amount:3,idempotencyKey:`coin-${suffix}-one`}});if(first.data.wallet.balance!==7||first.data.post.coinCount!==3)throw new Error('First contribution failed');
  const duplicate=await request(`/api/posts/${post.id}/coins`,{token:donor.token,method:'POST',body:{amount:3,idempotencyKey:`coin-${suffix}-one`}});if(!duplicate.data.duplicate||duplicate.data.wallet.balance!==7)throw new Error('Idempotency failed');
  await request(`/api/posts/${post.id}/coins`,{token:donor.token,method:'POST',body:{amount:1,idempotencyKey:`coin-${suffix}-two`}});
  let rejected=false;try{await request(`/api/posts/${post.id}/coins`,{token:donor.token,method:'POST',body:{amount:3,idempotencyKey:`coin-${suffix}-limit`}});}catch(error){rejected=error.status===409;}if(!rejected)throw new Error('Per-post limit failed');
  rejected=false;try{await request(`/api/posts/${post.id}/coins`,{token:owner.token,method:'POST',body:{amount:1,idempotencyKey:`coin-${suffix}-self`}});}catch(error){rejected=error.status===403;}if(!rejected)throw new Error('Self contribution was allowed');
  const daily=await request('/api/coins/tasks/daily_login/claim',{token:donor.token,method:'POST',body:{}});if(daily.data.wallet.balance!==7)throw new Error('Daily task reward failed');
  const admin=(await request('/api/user/login',{method:'POST',body:{username:'admin',password:'admin123456'}})).data;
  const removed=await request(`/api/admin/posts/${post.id}`,{token:admin.token,method:'DELETE'});if(removed.data.refunded!==4)throw new Error('Moderation refund failed');
  const refundedWallet=(await request('/api/coins/wallet',{token:donor.token})).data;if(refundedWallet.balance!==11)throw new Error('Refund balance failed');
  const likedPost=(await request('/api/posts',{token:owner.token,method:'POST',body:{content:'点赞里程碑作品',images:['https://example.com/art2.jpg']}})).data;
  for(let index=0;index<10;index++){const liker=await user(`liker${index}_${suffix}`);await request(`/api/posts/${likedPost.id}/like`,{token:liker.token,method:'POST',body:{}});}
  if(!databasePath)throw new Error('TEST_DB_PATH is required');const db=new DatabaseSync(databasePath);db.prepare("UPDATE post_likes SET create_time=datetime('now','-25 hours') WHERE post_id=?").run(likedPost.id);db.close();
  const tasks=(await request('/api/coins/tasks',{token:owner.token})).data.items;const likeTask=tasks.find(item=>item.code==='likes_milestone');if(!likeTask?.claimable)throw new Error('Like milestone not claimable');
  const likeReward=await request('/api/coins/tasks/likes_milestone/claim',{token:owner.token,method:'POST',body:{}});if(likeReward.data.gained!==1)throw new Error('Like milestone reward failed');
  console.log(JSON.stringify({ok:true,postId:post.id,refunded:removed.data.refunded,donorBalance:refundedWallet.balance,likeReward:likeReward.data.gained},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
