const crypto = require('node:crypto');

const EXHIBITION_REWARDS = Object.freeze({
  winner:20,
  curatorPool:30,
  curatorUserCap:5,
  expert:5,
  minimumCuratorChoices:10,
  minimumExpertCommentLength:50,
  minimumWinnerExperts:3
});

function createExhibitionFeature({ db, requireUser, sendJson, applyCoinChange, ensureCoinWallet }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS exhibition_rounds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','settled')),
      base_tickets INTEGER NOT NULL DEFAULT 30,
      bonus_cap INTEGER NOT NULL DEFAULT 10,
      per_entry_cap INTEGER NOT NULL DEFAULT 5,
      starts_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      ends_at TEXT NOT NULL,
      settled_at TEXT,
      winner_entry_id INTEGER,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS exhibition_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      round_id INTEGER NOT NULL REFERENCES exhibition_rounds(id) ON DELETE CASCADE,
      post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      image_url TEXT NOT NULL,
      ai_model TEXT NOT NULL,
      ai_disclosure TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','removed')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(round_id,post_id),
      UNIQUE(round_id,user_id)
    );
    CREATE TABLE IF NOT EXISTS exhibition_ticket_wallets (
      round_id INTEGER NOT NULL REFERENCES exhibition_rounds(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      base_tickets INTEGER NOT NULL DEFAULT 30,
      bonus_tickets INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(round_id,user_id)
    );
    CREATE TABLE IF NOT EXISTS exhibition_views (
      round_id INTEGER NOT NULL REFERENCES exhibition_rounds(id) ON DELETE CASCADE,
      entry_id INTEGER NOT NULL REFERENCES exhibition_entries(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(round_id,entry_id,user_id)
    );
    CREATE TABLE IF NOT EXISTS exhibition_choices (
      round_id INTEGER NOT NULL REFERENCES exhibition_rounds(id) ON DELETE CASCADE,
      entry_id INTEGER NOT NULL REFERENCES exhibition_entries(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      action TEXT NOT NULL CHECK(action IN ('support','skip')),
      amount INTEGER NOT NULL DEFAULT 0 CHECK(amount BETWEEN 0 AND 5),
      reason TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(round_id,entry_id,user_id)
    );
    CREATE TABLE IF NOT EXISTS exhibition_expert_scores (
      round_id INTEGER NOT NULL REFERENCES exhibition_rounds(id) ON DELETE CASCADE,
      entry_id INTEGER NOT NULL REFERENCES exhibition_entries(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      composition INTEGER NOT NULL CHECK(composition BETWEEN 1 AND 10),
      brushwork INTEGER NOT NULL CHECK(brushwork BETWEEN 1 AND 10),
      color INTEGER NOT NULL CHECK(color BETWEEN 1 AND 10),
      creativity INTEGER NOT NULL CHECK(creativity BETWEEN 1 AND 10),
      completion INTEGER NOT NULL CHECK(completion BETWEEN 1 AND 10),
      overall_score REAL NOT NULL,
      comment TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(round_id,entry_id,user_id)
    );
    CREATE TABLE IF NOT EXISTS exhibition_rewards (
      round_id INTEGER NOT NULL REFERENCES exhibition_rounds(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reward_type TEXT NOT NULL,
      amount INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(round_id,user_id,reward_type)
    );
    CREATE INDEX IF NOT EXISTS idx_exhibition_entries_round ON exhibition_entries(round_id,status,id);
    CREATE INDEX IF NOT EXISTS idx_exhibition_choices_round ON exhibition_choices(round_id,entry_id,action);
    CREATE INDEX IF NOT EXISTS idx_exhibition_scores_round ON exhibition_expert_scores(round_id,entry_id);
  `);

  function ensureInitialRound() {
    const exists = db.prepare('SELECT 1 FROM exhibition_rounds LIMIT 1').get();
    if (!exists) db.prepare("INSERT INTO exhibition_rounds(title,description,ends_at) VALUES (?,?,datetime('now','+7 days'))").run('墨韵 AI 创作展 · 第1期','从工坊作品中共同选出本期最值得继续发展的 AI 国画创作。');
  }
  ensureInitialRound();

  function json(value, fallback = []) { try { return JSON.parse(value); } catch { return fallback; } }
  function activeOrLatestRound() {
    return db.prepare("SELECT * FROM exhibition_rounds ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END,id DESC LIMIT 1").get();
  }
  function isOpen(round) { return round?.status === 'active' && new Date(round.ends_at).getTime() > Date.now(); }
  function calculateBonus(round, userId) {
    const previous = db.prepare("SELECT * FROM exhibition_rounds WHERE id<? AND status='settled' ORDER BY id DESC LIMIT 1").get(round.id);
    if (!previous) return 0;
    const activity = db.prepare(`SELECT COUNT(*) AS choices,
      SUM(CASE WHEN length(trim(COALESCE(reason,'')))>=20 THEN 1 ELSE 0 END) AS reasons
      FROM exhibition_choices WHERE round_id=? AND user_id=?`).get(previous.id,userId);
    const expertScores = Number(db.prepare('SELECT COUNT(*) AS n FROM exhibition_expert_scores WHERE round_id=? AND user_id=?').get(previous.id,userId).n||0);
    return Math.min(round.bonus_cap, (Number(activity.choices||0)>=10?2:0) + Math.min(3,Number(activity.reasons||0)) + (expertScores?2:0));
  }
  function ensureTicketWallet(round, userId) {
    let wallet = db.prepare('SELECT * FROM exhibition_ticket_wallets WHERE round_id=? AND user_id=?').get(round.id,userId);
    if (!wallet) {
      db.prepare('INSERT OR IGNORE INTO exhibition_ticket_wallets(round_id,user_id,base_tickets,bonus_tickets) VALUES (?,?,?,?)').run(round.id,userId,round.base_tickets,calculateBonus(round,userId));
      wallet = db.prepare('SELECT * FROM exhibition_ticket_wallets WHERE round_id=? AND user_id=?').get(round.id,userId);
    }
    const spent = Number(db.prepare("SELECT COALESCE(SUM(amount),0) AS n FROM exhibition_choices WHERE round_id=? AND user_id=? AND action='support'").get(round.id,userId).n||0);
    return { base:wallet.base_tickets,bonus:wallet.bonus_tickets,total:wallet.base_tickets+wallet.bonus_tickets,spent,remaining:wallet.base_tickets+wallet.bonus_tickets-spent };
  }
  function rawEntries(roundId) {
    return db.prepare(`SELECT e.*,u.username,u.nickname,u.avatar,
      (SELECT COUNT(*) FROM exhibition_views v WHERE v.entry_id=e.id) AS view_count,
      (SELECT COUNT(*) FROM exhibition_choices c WHERE c.entry_id=e.id AND c.action='support') AS supporter_count,
      (SELECT COALESCE(SUM(amount),0) FROM exhibition_choices c WHERE c.entry_id=e.id AND c.action='support') AS ticket_count,
      (SELECT AVG(overall_score) FROM exhibition_expert_scores s WHERE s.entry_id=e.id) AS expert_average,
      (SELECT COUNT(*) FROM exhibition_expert_scores s WHERE s.entry_id=e.id) AS expert_count
      FROM exhibition_entries e JOIN users u ON u.id=e.user_id
      WHERE e.round_id=? AND e.status='active' AND u.status=0 ORDER BY e.id`).all(roundId);
  }
  function scoreFor(row) {
    const views = Math.max(10,Number(row.view_count||0));
    const supportRate = Math.min(100,Number(row.supporter_count||0)/views*100);
    const intensity = Number(row.supporter_count||0) ? Math.min(100,Number(row.ticket_count||0)/(Number(row.supporter_count)*5)*100) : 0;
    const communityScore = supportRate*.7 + intensity*.3;
    const expertScore = row.expert_average===null ? null : Number(row.expert_average);
    return { communityScore,expertScore,finalScore:expertScore===null?communityScore:communityScore*.7+expertScore*.3 };
  }
  function entryView(row, userId = 0) {
    const scores=scoreFor(row);
    const choice=userId?db.prepare('SELECT action,amount,reason FROM exhibition_choices WHERE round_id=? AND entry_id=? AND user_id=?').get(row.round_id,row.id,userId):null;
    const myExpertScore=userId?db.prepare('SELECT composition,brushwork,color,creativity,completion,overall_score AS overallScore,comment FROM exhibition_expert_scores WHERE round_id=? AND entry_id=? AND user_id=?').get(row.round_id,row.id,userId):null;
    return { id:row.id,roundId:row.round_id,postId:row.post_id,userId:row.user_id,title:row.title,imageUrl:row.image_url,aiModel:row.ai_model,aiDisclosure:row.ai_disclosure,createdAt:row.created_at,author:{id:row.user_id,username:row.username,nickname:row.nickname,avatar:row.avatar},views:Number(row.view_count||0),supporters:Number(row.supporter_count||0),tickets:Number(row.ticket_count||0),expertAverage:scores.expertScore,expertCount:Number(row.expert_count||0),communityScore:Number(scores.communityScore.toFixed(1)),finalScore:Number(scores.finalScore.toFixed(1)),myChoice:choice||null,myExpertScore:myExpertScore||null };
  }
  function ranked(round, userId = 0) { return rawEntries(round.id).map(row=>entryView(row,userId)).sort((a,b)=>b.finalScore-a.finalScore||b.supporters-a.supporters||a.id-b.id).map((item,index)=>({...item,rank:index+1,winner:round.winner_entry_id===item.id})); }
  function hideLiveMetrics(item){return{...item,rank:null,winner:false,views:null,supporters:null,tickets:null,communityScore:null,expertAverage:null,expertCount:null,finalScore:null};}
  function visibleLeaderboard(round,userId=0){
    const items=ranked(round,userId);
    if(!isOpen(round))return items;
    return items.sort((a,b)=>a.id-b.id).map(hideLiveMetrics);
  }
  function curatorAllocations(round,winner){
    const rows=db.prepare(`SELECT c.user_id AS userId,c.amount
      FROM exhibition_choices c JOIN users u ON u.id=c.user_id
      WHERE c.round_id=? AND c.entry_id=? AND c.action='support' AND c.amount>0
        AND u.status=0 AND u.role<>'ai'
        AND (SELECT COUNT(*) FROM exhibition_choices activity WHERE activity.round_id=c.round_id AND activity.user_id=c.user_id)>=?`).all(round.id,winner.id,EXHIBITION_REWARDS.minimumCuratorChoices);
    const total=rows.reduce((sum,row)=>sum+Number(row.amount||0),0);
    if(!total)return [];
    const allocations=rows.map(row=>{const exact=EXHIBITION_REWARDS.curatorPool*Number(row.amount)/total;return{userId:Number(row.userId),tickets:Number(row.amount),amount:Math.min(EXHIBITION_REWARDS.curatorUserCap,Math.floor(exact)),remainder:exact-Math.floor(exact)};});
    let remaining=EXHIBITION_REWARDS.curatorPool-allocations.reduce((sum,item)=>sum+item.amount,0);
    const order=[...allocations].sort((a,b)=>b.remainder-a.remainder||b.tickets-a.tickets||a.userId-b.userId);
    while(remaining>0){let changed=false;for(const item of order){if(remaining<=0)break;if(item.amount>=EXHIBITION_REWARDS.curatorUserCap)continue;item.amount+=1;remaining-=1;changed=true;}if(!changed)break;}
    return allocations.filter(item=>item.amount>0);
  }
  function roundView(round) {
    const count=Number(db.prepare("SELECT COUNT(*) AS n FROM exhibition_entries WHERE round_id=? AND status='active'").get(round.id).n||0);
    return { id:round.id,title:round.title,description:round.description,status:round.status,baseTickets:round.base_tickets,bonusCap:round.bonus_cap,perEntryCap:round.per_entry_cap,startsAt:round.starts_at,endsAt:round.ends_at,settledAt:round.settled_at,entryCount:count,winnerEntryId:round.winner_entry_id,open:isOpen(round) };
  }
  function requireRound(res) { const round=activeOrLatestRound(); if(!round)sendJson(res,404,404,'当前没有创作展'); return round; }
  function requireAdmin(req,res){const user=requireUser(req,res);if(!user)return null;if(user.role!=='admin'){sendJson(res,403,403,'仅管理员可以管理创作展');return null;}return user;}
  function entryById(id) { return db.prepare(`SELECT e.*,u.username,u.nickname,u.avatar,
    (SELECT COUNT(*) FROM exhibition_views v WHERE v.entry_id=e.id) AS view_count,
    (SELECT COUNT(*) FROM exhibition_choices c WHERE c.entry_id=e.id AND c.action='support') AS supporter_count,
    (SELECT COALESCE(SUM(amount),0) FROM exhibition_choices c WHERE c.entry_id=e.id AND c.action='support') AS ticket_count,
    (SELECT AVG(overall_score) FROM exhibition_expert_scores s WHERE s.entry_id=e.id) AS expert_average,
    (SELECT COUNT(*) FROM exhibition_expert_scores s WHERE s.entry_id=e.id) AS expert_count
    FROM exhibition_entries e JOIN users u ON u.id=e.user_id WHERE e.id=? AND e.status='active' AND u.status=0`).get(id); }

  async function handle(req,res,url,pathParts) {
    if (pathParts[0]!=='api'||pathParts[1]!=='exhibitions') return false;
    if (req.method==='GET'&&url.pathname==='/api/exhibitions/current') {
      const me=requireUser(req,res);if(!me)return true;const round=requireRound(res);if(!round)return true;
      const myEntryRow=db.prepare('SELECT id FROM exhibition_entries WHERE round_id=? AND user_id=? AND status=\'active\'').get(round.id,me.id);
      const choices=Number(db.prepare('SELECT COUNT(*) AS n FROM exhibition_choices WHERE round_id=? AND user_id=?').get(round.id,me.id).n||0);
      const myEntry=myEntryRow?entryView(entryById(myEntryRow.id),me.id):null;
      return sendJson(res,200,200,'获取成功',{round:roundView(round),wallet:ensureTicketWallet(round,me.id),myEntry:myEntry&&isOpen(round)?hideLiveMetrics(myEntry):myEntry,choices,leaderboard:visibleLeaderboard(round,me.id),rewardRules:EXHIBITION_REWARDS}),true;
    }
    if (req.method==='GET'&&url.pathname==='/api/exhibitions/current/candidates') {
      const me=requireUser(req,res);if(!me)return true;const round=requireRound(res);if(!round)return true;
      const rows=db.prepare("SELECT id,work_title,content,images,creation_goal,create_time FROM posts WHERE user_id=? AND status=0 AND work_type='artwork' AND images<>'[]' ORDER BY datetime(create_time) DESC").all(me.id);
      const submitted=new Set(db.prepare('SELECT post_id FROM exhibition_entries WHERE round_id=?').all(round.id).map(row=>row.post_id));
      return sendJson(res,200,200,'获取成功',{items:rows.map(row=>({id:row.id,title:row.work_title||String(row.content||'').slice(0,30)||`作品 ${row.id}`,imageUrl:json(row.images)[0]||'',creationGoal:row.creation_goal||'',createTime:row.create_time,submitted:submitted.has(row.id)}))}),true;
    }
    if (req.method==='GET'&&url.pathname==='/api/exhibitions/current/card') {
      const me=requireUser(req,res);if(!me)return true;const round=requireRound(res);if(!round)return true;
      const candidates=rawEntries(round.id).filter(row=>row.user_id!==me.id&&!db.prepare('SELECT 1 FROM exhibition_choices WHERE round_id=? AND entry_id=? AND user_id=?').get(round.id,row.id,me.id));
      if(!candidates.length)return sendJson(res,200,200,'本期作品已浏览完',{entry:null}),true;
      const under=candidates.filter(row=>Number(row.view_count||0)<10).sort((a,b)=>a.view_count-b.view_count||a.id-b.id);
      let selected=under[0];
      if(!selected){const ordered=[...candidates].sort((a,b)=>scoreFor(b).finalScore-scoreFor(a).finalScore);selected=Math.random()<.2?ordered[ordered.length-1]:ordered[0];}
      db.prepare('INSERT OR IGNORE INTO exhibition_views(round_id,entry_id,user_id) VALUES (?,?,?)').run(round.id,selected.id,me.id);
      return sendJson(res,200,200,'获取成功',{entry:hideLiveMetrics(entryView(entryById(selected.id),me.id))}),true;
    }
    if (req.method==='POST'&&url.pathname==='/api/exhibitions/current/entries') {
      const me=requireUser(req,res);if(!me)return true;const round=requireRound(res);if(!round)return true;if(!isOpen(round))return sendJson(res,409,409,'本期展览已停止报名'),true;
      const body=await readRequest(req);const postId=Number(body.postId);const post=db.prepare("SELECT * FROM posts WHERE id=? AND user_id=? AND status=0 AND work_type='artwork'").get(postId,me.id);
      if(!post)return sendJson(res,404,404,'请选择自己的作品成长档案'),true;const images=json(post.images);if(!images[0])return sendJson(res,400,400,'参展作品需要至少一张图片'),true;
      const model=String(body.aiModel||'').trim().slice(0,100);const disclosure=String(body.aiDisclosure||'').trim().slice(0,500);
      if(!model)return sendJson(res,400,400,'请填写作品使用的 AI 模型或工坊工具'),true;if(disclosure.length<10)return sendJson(res,400,400,'请用至少10个字说明 AI 与作者分别完成了什么'),true;
      try{const result=db.prepare('INSERT INTO exhibition_entries(round_id,post_id,user_id,title,image_url,ai_model,ai_disclosure) VALUES (?,?,?,?,?,?,?)').run(round.id,post.id,me.id,String(post.work_title||post.content||`作品 ${post.id}`).slice(0,100),String(images[0]),model,disclosure);return sendJson(res,201,200,'作品已提交本期 AI 创作展',entryView(entryById(Number(result.lastInsertRowid)),me.id)),true;}catch(error){if(String(error.message).includes('UNIQUE'))return sendJson(res,409,409,'每位作者每期只能提交一件作品'),true;throw error;}
    }
    const entryMatch=url.pathname.match(/^\/api\/exhibitions\/entries\/(\d+)\/(support|skip|expert-score)$/);
    if(req.method==='POST'&&entryMatch){
      const me=requireUser(req,res);if(!me)return true;const entry=entryById(Number(entryMatch[1]));if(!entry)return sendJson(res,404,404,'参展作品不存在'),true;const round=db.prepare('SELECT * FROM exhibition_rounds WHERE id=?').get(entry.round_id);if(!isOpen(round))return sendJson(res,409,409,'本期策展已经结束'),true;if(entry.user_id===me.id)return sendJson(res,403,403,'不能为自己的参展作品操作'),true;
      const body=await readRequest(req);const action=entryMatch[2];
      if(action==='expert-score'){
        if(!me.expert_verified)return sendJson(res,403,403,'只有认证专家可以提交专业评分'),true;const keys=['composition','brushwork','color','creativity','completion'];const values=keys.map(key=>Number(body[key]));if(values.some(value=>!Number.isInteger(value)||value<1||value>10))return sendJson(res,400,400,'五项专家评分均需为1至10分'),true;const comment=String(body.comment||'').trim().slice(0,500);const overall=values.reduce((sum,value)=>sum+value,0)/values.length*10;db.prepare(`INSERT INTO exhibition_expert_scores(round_id,entry_id,user_id,composition,brushwork,color,creativity,completion,overall_score,comment) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(round_id,entry_id,user_id) DO UPDATE SET composition=excluded.composition,brushwork=excluded.brushwork,color=excluded.color,creativity=excluded.creativity,completion=excluded.completion,overall_score=excluded.overall_score,comment=excluded.comment,updated_at=CURRENT_TIMESTAMP`).run(round.id,entry.id,me.id,...values,overall,comment||null);return sendJson(res,200,200,'专业评分已保存',hideLiveMetrics(entryView(entryById(entry.id),me.id))),true;
      }
      if(db.prepare('SELECT 1 FROM exhibition_choices WHERE round_id=? AND entry_id=? AND user_id=?').get(round.id,entry.id,me.id))return sendJson(res,409,409,'你已经对这件作品作出选择'),true;
      const reason=String(body.reason||'').trim().slice(0,300);
      if(action==='skip'){db.prepare("INSERT INTO exhibition_choices(round_id,entry_id,user_id,action,amount,reason) VALUES (?,?,?,'skip',0,?)").run(round.id,entry.id,me.id,reason||null);return sendJson(res,200,200,'已跳过这件作品',{wallet:ensureTicketWallet(round,me.id)}),true;}
      const amount=Number(body.amount);if(!Number.isInteger(amount)||amount<1||amount>round.per_entry_cap)return sendJson(res,400,400,`每件作品可投入1至${round.per_entry_cap}张策展票`),true;const wallet=ensureTicketWallet(round,me.id);if(wallet.remaining<amount)return sendJson(res,409,409,'本期策展票不足'),true;
      db.prepare("INSERT INTO exhibition_choices(round_id,entry_id,user_id,action,amount,reason) VALUES (?,?,?,'support',?,?)").run(round.id,entry.id,me.id,amount,reason||null);return sendJson(res,200,200,`已投入 ${amount} 张策展票`,{wallet:ensureTicketWallet(round,me.id),entry:hideLiveMetrics(entryView(entryById(entry.id),me.id))}),true;
    }
    if(req.method==='POST'&&url.pathname==='/api/exhibitions/current/settle'){
      const admin=requireAdmin(req,res);if(!admin)return true;const round=requireRound(res);if(!round)return true;if(round.status!=='active')return sendJson(res,409,409,'本期已经完成结算'),true;const ranking=ranked(round);if(!ranking.length)return sendJson(res,409,409,'本期还没有参展作品'),true;const winner=ranking[0];
      const curatorRewards=curatorAllocations(round,winner);
      const winnerExperts=db.prepare(`SELECT s.user_id AS userId FROM exhibition_expert_scores s JOIN users u ON u.id=s.user_id
        WHERE s.round_id=? AND s.entry_id=? AND u.status=0 AND u.expert_verified=1 AND u.role<>'ai'
          AND length(trim(COALESCE(s.comment,'')))>=? ORDER BY s.user_id`).all(round.id,winner.id,EXHIBITION_REWARDS.minimumExpertCommentLength);
      const rewardedExperts=winnerExperts.length>=EXHIBITION_REWARDS.minimumWinnerExperts?winnerExperts:[];
      db.exec('BEGIN IMMEDIATE');try{
        db.prepare("UPDATE exhibition_rounds SET status='settled',settled_at=CURRENT_TIMESTAMP,winner_entry_id=? WHERE id=?").run(winner.id,round.id);
        ensureCoinWallet(winner.userId);applyCoinChange(winner.userId,EXHIBITION_REWARDS.winner,{entryType:'earn',sourceType:'exhibition_winner',sourceId:round.id,description:`《${winner.title}》获得本期 AI 创作展优胜`,idempotencyKey:`exhibition:winner:${round.id}:${winner.userId}`});db.prepare("INSERT OR IGNORE INTO exhibition_rewards(round_id,user_id,reward_type,amount) VALUES (?,?,'winner',?)").run(round.id,winner.userId,EXHIBITION_REWARDS.winner);
        for(const curator of curatorRewards){ensureCoinWallet(curator.userId);applyCoinChange(curator.userId,curator.amount,{entryType:'earn',sourceType:'exhibition_curator',sourceId:round.id,description:`按有效支持比例分配本期策展奖励（${curator.tickets}票）`,idempotencyKey:`exhibition:curator:${round.id}:${curator.userId}`});db.prepare("INSERT OR IGNORE INTO exhibition_rewards(round_id,user_id,reward_type,amount) VALUES (?,?,'curator',?)").run(round.id,curator.userId,curator.amount);}
        for(const expert of rewardedExperts){ensureCoinWallet(expert.userId);applyCoinChange(expert.userId,EXHIBITION_REWARDS.expert,{entryType:'earn',sourceType:'exhibition_expert',sourceId:round.id,description:'完成本期优胜作品的有效专业点评',idempotencyKey:`exhibition:expert:${round.id}:${expert.userId}`});db.prepare("INSERT OR IGNORE INTO exhibition_rewards(round_id,user_id,reward_type,amount) VALUES (?,?,'expert',?)").run(round.id,expert.userId,EXHIBITION_REWARDS.expert);}
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      return sendJson(res,200,200,'本期创作展已结算',{winner,winnerReward:EXHIBITION_REWARDS.winner,curatorRewardUsers:curatorRewards.length,curatorRewardCoins:curatorRewards.reduce((sum,item)=>sum+item.amount,0),expertRewardUsers:rewardedExperts.length,expertRewardCoins:rewardedExperts.length*EXHIBITION_REWARDS.expert}),true;
    }
    if(req.method==='POST'&&url.pathname==='/api/exhibitions/rounds'){
      const admin=requireAdmin(req,res);if(!admin)return true;if(db.prepare("SELECT 1 FROM exhibition_rounds WHERE status='active'").get())return sendJson(res,409,409,'请先结算当前展览'),true;const body=await readRequest(req);const nextNumber=Number(db.prepare('SELECT COALESCE(MAX(id),0)+1 AS n FROM exhibition_rounds').get().n);const title=String(body.title||`墨韵 AI 创作展 · 第${nextNumber}期`).trim().slice(0,100);const description=String(body.description||'从工坊作品中共同选出本期最值得继续发展的 AI 国画创作。').trim().slice(0,500);const days=Math.min(30,Math.max(1,Number(body.days)||7));const endsAt=new Date(Date.now()+days*86400000).toISOString();const result=db.prepare('INSERT INTO exhibition_rounds(title,description,ends_at,created_by) VALUES (?,?,?,?)').run(title,description,endsAt,admin.id);const round=db.prepare('SELECT * FROM exhibition_rounds WHERE id=?').get(Number(result.lastInsertRowid));return sendJson(res,201,200,'新一期 AI 创作展已开启',roundView(round)),true;
    }
    return sendJson(res,404,404,'创作展接口不存在'),true;
  }

  function readRequest(req) {
    return new Promise((resolve,reject)=>{let value='';req.on('data',chunk=>{value+=chunk;if(value.length>1024*1024){reject(new Error('请求内容过大'));req.destroy();}});req.on('end',()=>{if(!value)return resolve({});try{resolve(JSON.parse(value));}catch{reject(new Error('请求格式必须为 JSON'));}});});
  }

  return { handle };
}

module.exports = { createExhibitionFeature };
