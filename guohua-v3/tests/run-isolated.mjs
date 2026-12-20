import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = await mkdtemp(path.join(tmpdir(), 'guohua-tests-'));
const model = createServer((req, res) => {
  req.resume();
  const content = JSON.stringify({theme:'山水', critique:'近景树石与远山在墨色上形成对比，建议以淡墨衔接中景，保留水面的留白。'.repeat(4)});
  res.end(JSON.stringify({choices:[{message:{content}}]}));
});
model.listen(0, '127.0.0.1');
await once(model, 'listening');
const users = new Map([['admin',{id:1,username:'admin',password:'admin123456',authorities:['ROLE_ADMIN']}]]);
const tokens = new Map();
const core = createServer(async (req,res) => {
  res.setHeader('Content-Type','application/json');
  const reply = data => res.end(JSON.stringify({success:true,data}));
  if (req.url === '/api/user/community-identity') {
    const actor = tokens.get(req.headers.authorization);
    if (actor) return reply({id:actor.id,username:actor.username,authorities:actor.authorities});
  } else {
    let json = '';
    for await (const chunk of req) json += chunk;
    const {username,password,email,fullName} = JSON.parse(json);
    if (username === 'li_bai_ai' && req.url === '/api/auth/register' && (!email || !fullName)) {
      return res.writeHead(400).end('{}');
    }
    if (req.url === '/api/auth/register' && !users.has(username)) {
      const id = users.size + 1;
      users.set(username,{id,username,password,authorities:[]});
      return reply({userId:id});
    }
    const actor = users.get(username);
    if (req.url === '/api/auth/login' && actor && actor.password === password) {
      const token = randomBytes(20).toString('hex');
      tokens.set('Bearer ' + token,actor);
      return reply({token,userId:actor.id});
    }
  }
  res.writeHead(401).end('{}');
});
core.listen(0, '127.0.0.1');
await once(core, 'listening');
const env = {
  ...process.env, HOST:'127.0.0.1', PORT:'0', DATA_DIR:temp, UPLOAD_DIR:path.join(temp,'uploads'),
  TEST_DB_PATH:path.join(temp,'guohua-community.db'),
  COMMUNITY_CORE_ORIGIN:'http://127.0.0.1:' + core.address().port,
  DEEPSEEK_BASE_URL:'http://127.0.0.1:' + model.address().port,
  DASHSCOPE_API_KEY:'', DEEPSEEK_API_KEY:'', TEST_AI_ANNOTATION_PROVIDER:'deepseek',
  TEST_ADMIN_USERNAME:'admin', TEST_ADMIN_PASSWORD:'admin123456'
};
const server = spawn(process.execPath, ['server.js'], {cwd:root, env, stdio:['ignore','pipe','inherit']});
try {
  const [chunk] = await Promise.race([
    once(server.stdout,'data'),
    once(server,'exit').then(() => {throw Error('Server stopped');})
  ]);
  const port = chunk.toString().match(/localhost:(\d+)/)[1];
  env.TEST_BASE_URL = 'http://127.0.0.1:' + port;
  const request = async (endpoint, token, body, method = body ? 'POST' : 'GET') => {
    const response = await fetch(env.TEST_BASE_URL + '/api/' + endpoint, {
      method, headers:{'Content-Type':'application/json', Authorization:token ? 'Bearer ' + token : ''},
      body:JSON.stringify(body)
    });
    const {data} = await response.json();
    return {status:response.status,data};
  };
  const credentials = {username:'li_bai_ai', password:'Fixture123!'};
  const login = () => request('user/login',null, credentials);
  assert.equal((await login()).status,401);
  assert.equal((await request('user/register',null,{...credentials,confirmPassword:credentials.password})).status,400);
  const registration = {...credentials, confirmPassword:credentials.password, fullName:'测试',email:'test@example.org'};
  assert.equal((await request('user/register',null,registration)).status,201);
  const {token,user} = (await login()).data;
  assert.equal(user.role,'user');
  assert.notEqual(user.username,credentials.username);
  assert.equal((await login()).data.user.id,user.id);
  const admin = (await request('user/login',null,{username:'admin',password:'admin123456'})).data;
  const {fields} = (await request('archives',token)).data;
  const values = Object.fromEntries(fields.personal.map(field=>[field.label,field.options?.[0] || '测试']));
  assert.equal((await request('archives',token,{kind:'personal',values})).status,200);
  const item = (await request('archives',token)).data.items[0];
  const review = {id:item.id,revision:item.revision,status:'published'};
  assert.equal((await request('archives',token,review,'PATCH')).status,403);
  assert.equal((await request('archives',admin.token,review,'PATCH')).status,200);
  assert.equal((await request('archives',admin.token,review,'PATCH')).status,409);
  await request('user/logout',token,{});
  assert.equal((await request('user/profile',token)).status,401);
  const revoked = (await login()).data.token;
  tokens.clear();
  assert.equal((await request('user/profile',revoked)).status,401);
  console.log('PASS team identity, isolated names, archive review and revocation');
  const files = await readdir(path.join(root,'tests'));
  for (const file of files.filter(name => /^smoke-.*\.js$/.test(name))) {
    const child = spawn(process.execPath, ['tests/' + file], {cwd:root, env, stdio:'inherit',timeout:60000});
    const [code] = await once(child,'exit');
    console.log(code === 0 ? 'PASS' : 'FAIL', file);
    if (code !== 0) process.exitCode = 1;
  }
} finally {
  if (server.exitCode === null && server.signalCode === null) {
    server.kill();
    await once(server,'exit');
  }
  model.close();
  core.close();
  await rm(temp,{recursive:true,force:true,maxRetries:3});
}
