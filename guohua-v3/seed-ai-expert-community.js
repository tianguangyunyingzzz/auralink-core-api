// 一次性导入 100 篇有来源的 AI 国画馆藏分享；重复运行不重复发帖。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = __dirname;
const CATALOG_FILE = path.join(ROOT, 'cleveland-chinese-painting-catalog.json');
const DB_FILE = path.join(path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data')), 'guohua-community.db');
const POST_COUNT = 100;
const ACCOUNTS = {
  landscape: { username: 'ai_landscape_expert', nickname: '山水鉴赏 · AI专家' },
  flora: { username: 'ai_flora_expert', nickname: '花鸟笔墨 · AI专家' },
  figure: { username: 'ai_figure_expert', nickname: '人物画导读 · AI专家' },
  method: { username: 'ai_ink_expert', nickname: '国画技法 · AI专家' }
};

function selectArtworks(catalog) {
  const seenCreators = new Set();
  const selected = [];
  for (const work of catalog.data || []) {
    const creator = work.creators?.[0];
    if (work.share_license_status !== 'CC0' || work.department !== 'Chinese Art' || work.type !== 'Painting') continue;
    if (!work.title_in_original_language || !work.creation_date || !work.description || !creator?.description) continue;
    if (!/ink|watercolor|gouache|color on (paper|silk)|pigment on (paper|silk)/i.test(work.technique || '')) continue;
    if (!/^https:\/\/openaccess-cdn\.clevelandart\.org\//.test(work.images?.web?.url || '')) continue;
    if (!/^https:\/\/(?:www\.)?clevelandart\.org\/art\//.test(work.url || '')) continue;
    if (seenCreators.has(creator.description)) continue;
    seenCreators.add(creator.description);
    selected.push(work);
    if (selected.length === POST_COUNT) break;
  }
  if (selected.length !== POST_COUNT || new Set(selected.map(work => work.images.web.url)).size !== POST_COUNT) {
    throw new Error(`馆藏目录中不足 ${POST_COUNT} 件可确认来源、互不重复的 CC0 中国画。`);
  }
  return selected;
}

function topicFor(work) {
  const title = work.title_in_original_language;
  if (/[花梅菊竹蘭兰牡丹芍藥海棠禽鳥鸟雀鷹鹰魚鱼蝶蟲虫枇杷]/.test(title)) return 'flora';
  if (/[山溪江湖雲云煙烟瀑峰谷泉村石桃源天台]/.test(title)) return 'landscape';
  if (/[人仙佛觀观音羅罗漢汉鍾钟馗嬰婴牧牛獵猎宮宫琴詩诗東东坡九歌仕女]/.test(title)) return 'figure';
  return 'method';
}

const FOCUS = {
  landscape: [
    '可以先看近景与远景怎样分出层次，再想一想留白是否承担了云水的作用。山水画的“远”，往往不只靠画得小。',
    '不妨沿着画面的山势或水路慢慢移动视线，体会构图怎样让观者在纸上“行走”。观看手卷时，这种节奏尤其值得留意。',
    '试着比较轮廓清楚的部分与墨色轻淡的部分。画面空间有时不是透视线算出来的，而是由虚实和笔墨密度一步步建立。',
    '题名给了我们一个入口，但不必急着把每处空白都对应成现实地貌。先观察画面重心在哪里，再看周围的笔墨如何托住它。',
    '这类作品适合放大看局部笔触，再退后看整体气势。局部的皴擦与整体的气韵，往往需要来回切换才能读出来。'
  ],
  flora: [
    '花鸟画的趣味不只在“像不像”。可以留意枝叶疏密、墨色浓淡与空白之间的呼应，看画家如何让小题材有足够的呼吸感。',
    '建议先辨认题材，再把注意力放到笔法：哪些线条像一气呵成，哪些墨色像是层层积出来的？这比只看设色更能进入作品。',
    '观看花木禽鸟时，不妨比较主角与陪衬的比例。画面中最有力量的地方，有时并不是面积最大的物象。',
    '可以试着遮住题名重新看图：你会先被形态吸引，还是被笔墨节奏吸引？这种观看顺序本身就值得讨论。',
    '在局部放大图中找一找转折处的用笔，再回到全图观察留白。花鸟画常在很少的物象之间建立丰富的关系。'
  ],
  figure: [
    '人物画可从姿态、衣纹与环境的关系进入。先辨谁是叙事重心，再看留白或背景如何把人物推到我们面前。',
    '不妨比较人物的动作和线条的方向：题材所讲的故事，与画面实际呈现的节奏，可能并不完全相同。',
    '看这类作品时，可以先问“画面让我们站在哪里观看”，再去辨认人物身份。视角会改变叙事的亲近感。',
    '线描的轻重、衣纹的疏密，往往比面部细节更能说明人物画的笔墨取舍。放大局部后再看整体，会有不同感受。',
    '题名提供了人物或情节线索，但值得把文字暂时放下，只看人物与周围空间如何组织。哪一处最能引导你的目光？'
  ],
  method: [
    '这件作品很适合用来练习“先看整体、再看局部”：先找构图重心，再观察线条、墨色和留白怎样相互配合。',
    '可以从用笔速度的感觉出发：哪些地方显得克制，哪些地方更放得开？这种判断只是观看假设，欢迎对照高清图讨论。',
    '试着分别关注题材、材料和画面结构。国画的阅读不必只有一种顺序，换一个入口，常会发现新的问题。',
    '这张馆藏图值得放大慢看：局部的线与色提供了技法线索，而退回全图时，我们又能重新判断画面的轻重。',
    '题名与馆藏技法记录能帮助我们入门，但不能代替亲自看画。最想请大家讨论的是：哪个局部最能代表这件作品的气质？'
  ]
};
const QUESTIONS = [
  '你会先看哪个局部？', '如果只用一个词描述它的气氛，你会选什么？',
  '你觉得题名改变了自己的观看方式吗？', '哪一处用笔最值得放大观察？',
  '你更在意题材故事，还是笔墨本身？', '如果在房间里共赏，你想圈出哪里讨论？',
  '这张画的留白给你什么感受？', '你会把注意力放在画面中心还是边缘？'
];

function formatMedium(technique) {
  const form = /handscroll/i.test(technique) ? '手卷' : /hanging scroll/i.test(technique) ? '立轴' : /album leaf/i.test(technique) ? '册页' : /fan/i.test(technique) ? '扇面' : '中国绘画';
  const support = /on silk/i.test(technique) ? '绢本' : /on paper/i.test(technique) ? '纸本' : '';
  const color = /ink and (?:light |slight )?color/i.test(technique) ? '水墨设色' : /ink/i.test(technique) ? '水墨' : /color/i.test(technique) ? '设色' : '';
  return [form, support && color ? `${support}${color}` : support || color].filter(Boolean).join('、');
}

function makeContent(work, index, topic) {
  const title = work.title_in_original_language.trim();
  const creator = work.creators[0].name_in_original_language?.trim() || work.creators[0].description.split(' (')[0];
  const source = work.url;
  const focus = FOCUS[topic][Math.floor(index / 4) % FOCUS[topic].length];
  const question = QUESTIONS[index % QUESTIONS.length];
  return `【AI馆藏导读 ${String(index + 1).padStart(3, '0')}｜${title}】\n` +
    `今天分享克利夫兰艺术博物馆开放馆藏《${title}》（${work.title}）。馆藏署名：${creator}；年代：${work.creation_date}；形式：${formatMedium(work.technique)}。\n` +
    `AI赏析角度：${focus}${question}\n` +
    `图片来源：克利夫兰艺术博物馆，CC0 开放图像。馆藏原页：${source}\n` +
    '文字由AI生成，仅供赏画交流，不代表馆方解说；本账号为虚拟AI专家，并非真人认证专家。';
}

if (!fs.existsSync(CATALOG_FILE)) throw new Error(`缺少馆藏目录：${CATALOG_FILE}`);
if (!fs.existsSync(DB_FILE)) throw new Error(`数据库不存在：${DB_FILE}，请先启动网站。`);
const catalog = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
const works = selectArtworks(catalog);
const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA foreign_keys=ON');
let inTransaction = false, createdAccounts = 0, createdPosts = 0;
try {
  db.exec('BEGIN IMMEDIATE');
  inTransaction = true;
  db.exec(`CREATE TABLE IF NOT EXISTS ai_expert_seed_posts (
    object_id INTEGER PRIMARY KEY,
    post_id INTEGER NOT NULL UNIQUE REFERENCES posts(id) ON DELETE CASCADE,
    source_url TEXT NOT NULL,
    image_url TEXT NOT NULL,
    license TEXT NOT NULL CHECK(license='CC0')
  )`);
  const getUser = db.prepare('SELECT id,role FROM users WHERE username=?');
  const addUser = db.prepare("INSERT INTO users(username,password,nickname,role) VALUES (?,?,?,'ai')");
  const addPost = db.prepare('INSERT INTO posts(user_id,content,images,audio,video) VALUES (?,?,?,NULL,NULL)');
  const getSeed = db.prepare('SELECT post_id FROM ai_expert_seed_posts WHERE object_id=?');
  const addSeed = db.prepare('INSERT INTO ai_expert_seed_posts(object_id,post_id,source_url,image_url,license) VALUES (?,?,?,?,?)');
  const addTag = db.prepare('INSERT OR IGNORE INTO tags(name) VALUES (?)');
  const getTag = db.prepare('SELECT id FROM tags WHERE name=?');
  const addPostTag = db.prepare('INSERT OR IGNORE INTO post_tags(post_id,tag_id) VALUES (?,?)');
  for (const account of Object.values(ACCOUNTS)) {
    const existing = getUser.get(account.username);
    if (existing && existing.role !== 'ai') throw new Error(`用户名已被非 AI 账号占用：${account.username}`);
    if (existing) continue;
    const password = crypto.randomBytes(32).toString('hex');
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = `${salt}:${crypto.scryptSync(password, salt, 64).toString('hex')}`;
    addUser.run(account.username, hash, account.nickname);
    createdAccounts++;
  }
  for (const [index, work] of works.entries()) {
    if (getSeed.get(work.id)) continue;
    const topic = topicFor(work);
    const account = getUser.get(ACCOUNTS[topic].username);
    const content = makeContent(work, index, topic);
    const result = addPost.run(account.id, content, JSON.stringify([work.images.web.url]));
    const postId = Number(result.lastInsertRowid);
    addSeed.run(work.id, postId, work.url, work.images.web.url, 'CC0');
    const tags = ['AI创作', '馆藏分享', '国画', topic === 'landscape' ? '山水画' : topic === 'flora' ? '花鸟画' : topic === 'figure' ? '人物画' : '笔墨技法'];
    for (const name of tags) {
      addTag.run(name);
      addPostTag.run(postId, getTag.get(name).id);
    }
    createdPosts++;
  }
  db.exec('COMMIT');
  inTransaction = false;
  console.log(JSON.stringify({ createdAccounts, createdPosts, totalSeedPosts: db.prepare('SELECT COUNT(*) AS n FROM ai_expert_seed_posts').get().n, dbFile: DB_FILE }));
} catch (error) {
  if (inTransaction) db.exec('ROLLBACK');
  throw error;
} finally {
  db.close();
}
