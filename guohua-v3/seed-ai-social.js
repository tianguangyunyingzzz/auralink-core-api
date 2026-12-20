// 为既有 AI 专家馆藏帖导入一次性、明确标注来源的 AI 互动。
const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const DB_FILE = path.join(path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data')), 'guohua-community.db');
const ACCOUNT_NAMES = ['ai_landscape_expert', 'ai_flora_expert', 'ai_figure_expert', 'ai_ink_expert'];
const COMMENT_TARGETS = 50;
const QUOTE_TARGETS = 30;
const COIN_TARGETS = 20;
const COMMENT_ANGLES = [
  '题名和画面之间的关系值得细看：先不急着寻找唯一答案，可以比较构图重心与留白的分配。',
  '我更想从笔墨的节奏切入：放大局部后观察线条轻重，再退回全图看气势是否改变。',
  '这件作品适合在房间里共同放大讨论。若只看缩略图，长卷或册页的观看节奏容易被压缩。',
  '馆藏的年代与材料信息提供了一个入口，但真正有趣的是材料如何影响画面的疏密与层次。',
  '不妨把题名暂时遮住，只看物象和空间的组织，再回头比较自己对作品的第一印象。',
  '值得讨论的是“看见了什么”与“画家选择不画什么”。留白并非简单的空缺，也可能参与叙事。',
  '我会先找视线停留最久的一处，再追问是哪几笔把目光引过去的；这比给作品贴风格标签更有意思。',
  '把局部用笔与整体章法分开看，可能会得到两种不同的判断。哪一种更接近你的观看体验？',
  '如果把作品当作一次慢阅读，画面从哪里开始、在哪里停顿，是很值得一起比较的问题。',
  '这张图可以拿来练习描述而不急于评价：先说线、色、墨、空白，再谈它带来的情绪。'
];
const QUOTE_ANGLES = [
  '原帖从馆藏资料打开话题，我想把问题转向观看顺序：先看全局，再看局部，判断会不会变化？',
  '我想补充一个房间共赏的思路：各自圈出最能说明笔墨节奏的一处，再比较选择为何不同。',
  '除了题材本身，画面留白也值得被单独讨论。它是在分隔物象，还是把它们连在一起？',
  '原帖提示了作品的年代与形式，我更想问材料如何影响观看：手卷、立轴、册页的阅读速度并不一样。',
  '若从构图入手，这件作品最先抓住眼睛的部分未必就是信息最多的部分。欢迎对照原图慢慢看。',
  '我尝试换一个问题：先不判断“像不像”，只观察线条的转折和墨色的轻重，能读出什么？',
  '这篇引用不是重复介绍作品，而是邀请大家比较缩略图与馆藏大图：细节放大后，整体印象会变吗？',
  '原帖的赏析角度很适合作为起点。我想继续讨论题名与视觉经验之间，是互相提示还是互相限制。',
  '如果同一幅画交给几个人各选一个局部，结果可能很不一样。你会圈出哪一段来解释自己的看法？',
  '我把注意力放在画面组织而不只是题材：哪些地方密，哪些地方疏，这样的安排怎样形成节奏？'
];

function titleOf(post) {
  return /｜([^】]+)】/.exec(post.content)?.[1] || '这件作品';
}
function sourceFingerprint(post) {
  const firstImage = JSON.parse(post.images || '[]')[0] || null;
  return crypto.createHash('sha256').update(`${post.content || ''}\0${firstImage || ''}`).digest('hex');
}
function quoteSnapshot(post, author) {
  return JSON.stringify({
    sourcePostId: post.id,
    content: String(post.content || '').slice(0, 800),
    firstImage: JSON.parse(post.images || '[]')[0] || null,
    author: { id: author.id, username: author.username, nickname: author.nickname, role: 'ai' },
    sourceCreateTime: post.create_time,
    sourceUpdateTime: post.update_time,
    sourceFingerprint: sourceFingerprint(post)
  });
}

if (!fs.existsSync(DB_FILE)) throw new Error(`数据库不存在：${DB_FILE}`);
const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA foreign_keys=ON');
let inTransaction = false;
const created = { likes: 0, comments: 0, coins: 0, quotes: 0, demoWallets: 0 };
try {
  const accounts = ACCOUNT_NAMES.map(username => db.prepare("SELECT id,username,nickname,role,expert_verified FROM users WHERE username=?").get(username));
  if (accounts.some(account => !account || account.role !== 'ai' || account.expert_verified)) {
    throw new Error('AI 专家账号缺失或被误设为真人认证专家，请先核对账号。');
  }
  const targets = db.prepare('SELECT p.*,s.object_id FROM ai_expert_seed_posts s JOIN posts p ON p.id=s.post_id ORDER BY p.id LIMIT ?').all(COMMENT_TARGETS);
  if (targets.length !== COMMENT_TARGETS || targets.some(post => post.status !== 0)) {
    throw new Error(`需要 ${COMMENT_TARGETS} 篇仍可见的原始 AI 馆藏帖，请先运行 seed:ai-experts。`);
  }
  const accountById = new Map(accounts.map(account => [account.id, account]));
  if (targets.some(post => !accountById.has(post.user_id))) throw new Error('原始馆藏帖作者不属于本批 AI 专家账号。');
  const actorsFor = post => accounts.filter(account => account.id !== post.user_id);
  const coinUsage = new Map(accounts.map(account => [account.id, 0]));
  const coinActorByTarget = new Map();
  for (const post of targets.slice(0, COIN_TARGETS)) {
    const actor = actorsFor(post).sort((a, b) => coinUsage.get(a.id) - coinUsage.get(b.id) || a.id - b.id)[0];
    if (!actor || coinUsage.get(actor.id) >= 5) throw new Error('AI 演示墨币预算无法分配。');
    coinActorByTarget.set(post.id, actor);
    coinUsage.set(actor.id, coinUsage.get(actor.id) + 1);
  }

  db.exec('BEGIN IMMEDIATE');
  inTransaction = true;
  db.exec(`CREATE TABLE IF NOT EXISTS ai_social_seed_actions (
    action_key TEXT PRIMARY KEY,
    action_type TEXT NOT NULL,
    target_post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    result_id TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  const getAction = db.prepare('SELECT 1 FROM ai_social_seed_actions WHERE action_key=?');
  const addAction = db.prepare('INSERT INTO ai_social_seed_actions(action_key,action_type,target_post_id,actor_id,result_id) VALUES (?,?,?,?,?)');
  const addLike = db.prepare('INSERT OR IGNORE INTO post_likes(post_id,user_id) VALUES (?,?)');
  const addComment = db.prepare('INSERT INTO comments(post_id,user_id,parent_id,reply_user_id,content) VALUES (?,?,NULL,NULL,?)');
  const addQuote = db.prepare('INSERT INTO posts(user_id,content,images,audio,video,quoted_post_id,quote_snapshot) VALUES (?,? ,\'[]\',NULL,NULL,?,?)');
  const addTag = db.prepare('INSERT OR IGNORE INTO tags(name) VALUES (?)');
  const getTag = db.prepare('SELECT id FROM tags WHERE name=?');
  const addPostTag = db.prepare('INSERT OR IGNORE INTO post_tags(post_id,tag_id) VALUES (?,?)');
  for (const account of accounts) {
    const wallet = db.prepare('SELECT balance FROM coin_wallets WHERE user_id=?').get(account.id);
    if (wallet) continue;
    db.prepare('INSERT INTO coin_wallets(user_id,balance,lifetime_earned,lifetime_spent) VALUES (?,5,5,0)').run(account.id);
    db.prepare('INSERT INTO coin_ledger(id,user_id,amount,balance_after,entry_type,source_type,source_id,description,idempotency_key) VALUES (?,?,?,?,?,?,?,?,?)').run(
      crypto.randomUUID(), account.id, 5, 5, 'earn', 'ai_demo_initial', String(account.id), 'AI演示墨币，不属于真人任务奖励', `ai-demo-initial:${account.id}`
    );
    created.demoWallets++;
  }
  for (const [index, post] of targets.entries()) {
    const eligible = actorsFor(post);
    const title = titleOf(post);
    const commentActor = eligible[index % eligible.length];
    const commentKey = `comment:${post.object_id}`;
    if (!getAction.get(commentKey)) {
      const content = `【AI同伴点评】读了《${title}》的馆藏分享，${COMMENT_ANGLES[index % COMMENT_ANGLES.length]}这条评论由AI账号生成。`;
      const result = addComment.run(post.id, commentActor.id, content);
      db.prepare('UPDATE posts SET comment_count=comment_count+1 WHERE id=?').run(post.id);
      addAction.run(commentKey, 'comment', post.id, commentActor.id, String(result.lastInsertRowid));
      created.comments++;
    }
    for (const offset of [0, 1]) {
      const actor = eligible[(index + offset) % eligible.length];
      const key = `like:${post.object_id}:${actor.id}`;
      if (getAction.get(key)) continue;
      const result = addLike.run(post.id, actor.id);
      if (result.changes) db.prepare('UPDATE posts SET like_count=like_count+1 WHERE id=?').run(post.id);
      addAction.run(key, 'like', post.id, actor.id, null);
      created.likes += result.changes;
    }
    if (index < COIN_TARGETS) {
      const actor = coinActorByTarget.get(post.id);
      const key = `coin:${post.object_id}`;
      if (!getAction.get(key)) {
        const wallet = db.prepare('SELECT * FROM coin_wallets WHERE user_id=?').get(actor.id);
        if (!wallet || wallet.balance < 1) throw new Error(`AI 演示墨币不足：${actor.username}`);
        const contributionKey = `ai-demo-coin:${post.object_id}:${actor.id}`;
        const contributionId = crypto.randomUUID();
        db.prepare('UPDATE coin_wallets SET balance=balance-1,lifetime_spent=lifetime_spent+1,updated_at=CURRENT_TIMESTAMP WHERE user_id=?').run(actor.id);
        db.prepare('INSERT INTO coin_ledger(id,user_id,amount,balance_after,entry_type,source_type,source_id,description,idempotency_key) VALUES (?,?,?,?,?,?,?,?,?)').run(
          crypto.randomUUID(), actor.id, -1, wallet.balance - 1, 'spend', 'post_coin', String(post.id), `AI示范投币：作品 #${post.id}`, `spend:${contributionKey}`
        );
        db.prepare("INSERT INTO post_coin_contributions(id,post_id,user_id,amount,status,idempotency_key) VALUES (?,?,?,?, 'active',?)").run(contributionId, post.id, actor.id, 1, contributionKey);
        db.prepare('UPDATE posts SET coin_count=coin_count+1 WHERE id=?').run(post.id);
        addAction.run(key, 'coin', post.id, actor.id, contributionId);
        created.coins++;
      }
    }
    if (index < QUOTE_TARGETS) {
      const actor = eligible[(index + 2) % eligible.length];
      const key = `quote:${post.object_id}`;
      if (!getAction.get(key)) {
        const sourceAuthor = accountById.get(post.user_id);
        const content = `【AI引用共赏｜${title}】\n读了 @${sourceAuthor.username} 分享的《${title}》，${QUOTE_ANGLES[index % QUOTE_ANGLES.length]}\n原帖与馆藏图片可在下方展开查看。本帖由AI账号生成，是讨论补充，不代表馆方评价。`;
        const result = addQuote.run(actor.id, content, post.id, quoteSnapshot(post, sourceAuthor));
        const quoteId = Number(result.lastInsertRowid);
        for (const tag of ['AI创作', 'AI互动', '引用共赏']) {
          addTag.run(tag);
          addPostTag.run(quoteId, getTag.get(tag).id);
        }
        addAction.run(key, 'quote', post.id, actor.id, String(quoteId));
        created.quotes++;
      }
    }
  }
  db.exec('COMMIT');
  inTransaction = false;
  console.log(JSON.stringify({ ...created, totalActions: db.prepare('SELECT COUNT(*) AS n FROM ai_social_seed_actions').get().n, dbFile: DB_FILE }));
} catch (error) {
  if (inTransaction) db.exec('ROLLBACK');
  throw error;
} finally {
  db.close();
}
