const base=process.env.TEST_BASE_URL||'http://localhost:3103';
const suffix=Date.now().toString(36);
async function request(path,{token,method='GET',body}={}){const response=await fetch(base+path,{method,headers:{...(body!==undefined?{'Content-Type':'application/json'}:{}),...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});const result=await response.json();return {response,result};}
async function ok(path,options){const value=await request(path,options);if(!value.response.ok)throw new Error(`${options?.method||'GET'} ${path}: ${value.result.message||value.response.status}`);return value.result.data;}
async function createUser(prefix){const username=`${prefix}_${suffix}`.slice(0,20);await ok('/api/user/register',{method:'POST',body:{username,password:'test123456',confirmPassword:'test123456'}});const login=await ok('/api/user/login',{method:'POST',body:{username,password:'test123456'}});return {username,token:login.token,user:login.user};}
(async()=>{
  const owner=await createUser('quote_owner');const writer=await createUser('quote_writer');
  const original=await ok('/api/posts',{token:owner.token,method:'POST',body:{content:'这是一篇用于引用测试的原始国画作品说明。',images:['https://example.com/painting.jpg'],tags:['引用测试']}});
  const empty=await request('/api/posts',{token:writer.token,method:'POST',body:{content:'',quotedPostId:original.id,images:['https://example.com/own.jpg'],tags:[]}});if(empty.response.status!==400)throw new Error('Empty quote should be rejected');
  const self=await request('/api/posts',{token:owner.token,method:'POST',body:{content:'自',quotedPostId:original.id,images:[],tags:[]}});if(self.response.status!==403)throw new Error('Self quote should be rejected');
  const quoted=await ok('/api/posts',{token:writer.token,method:'POST',body:{content:'好',quotedPostId:original.id,images:[],tags:['赏析']}});
  if(!quoted.quote?.available||quoted.quote.id!==original.id||!quoted.quote.firstImage)throw new Error('Quote card missing');
  const notices=await ok('/api/notifications',{token:owner.token});if(notices.unread!==1||notices.items[0]?.targetId!==quoted.id)throw new Error('Quote notification missing');
  await ok(`/api/posts/${original.id}`,{token:owner.token,method:'PUT',body:{content:'原帖已经修改，但引用快照应该继续保留原来的文字。',images:['https://example.com/painting.jpg'],tags:['引用测试']}});
  const afterEdit=await ok(`/api/posts/${quoted.id}`,{token:writer.token});if(!afterEdit.post.quote.edited||!afterEdit.post.quote.content.includes('原始国画作品说明'))throw new Error('Quote snapshot/edit marker failed');
  const removed=await ok(`/api/posts/${quoted.id}/quote`,{token:writer.token,method:'DELETE'});if(removed.quote)throw new Error('Removing quote failed');
  const quotedAgain=await ok('/api/posts',{token:writer.token,method:'POST',body:{content:'这是第二篇引用内容，用来验证原帖删除后的安全占位显示。',quotedPostId:original.id,images:[],tags:[]}});
  await ok(`/api/posts/${original.id}`,{token:owner.token,method:'DELETE'});
  const afterDelete=await ok(`/api/posts/${quotedAgain.id}`,{token:writer.token});if(afterDelete.post.quote?.available!==false||afterDelete.post.quote.content)throw new Error('Unavailable quote should not expose snapshot');
  console.log(JSON.stringify({ok:true,originalId:original.id,quotedId:quoted.id,unavailableQuoteId:quotedAgain.id,notificationCount:notices.items.length},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
