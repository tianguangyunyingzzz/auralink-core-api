const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const root = path.resolve(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'guohua-ai-social-'));
const dbFile = path.join(tempDir, 'guohua-community.db');
let db;
try {
  db = new DatabaseSync(dbFile);
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, password TEXT NOT NULL, nickname TEXT NOT NULL, avatar TEXT, role TEXT NOT NULL, expert_verified INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), content TEXT NOT NULL, images TEXT NOT NULL, audio TEXT, video TEXT, like_count INTEGER NOT NULL DEFAULT 0, comment_count INTEGER NOT NULL DEFAULT 0, coin_count INTEGER NOT NULL DEFAULT 0, status INTEGER NOT NULL DEFAULT 0, create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, quoted_post_id INTEGER REFERENCES posts(id), quote_snapshot TEXT);
    CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
    CREATE TABLE post_tags (post_id INTEGER NOT NULL REFERENCES posts(id), tag_id INTEGER NOT NULL REFERENCES tags(id), PRIMARY KEY(post_id,tag_id));
    CREATE TABLE post_likes (post_id INTEGER NOT NULL REFERENCES posts(id), user_id INTEGER NOT NULL REFERENCES users(id), create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(post_id,user_id));
    CREATE TABLE comments (id INTEGER PRIMARY KEY, post_id INTEGER NOT NULL REFERENCES posts(id), user_id INTEGER NOT NULL REFERENCES users(id), parent_id INTEGER, reply_user_id INTEGER, content TEXT NOT NULL, like_count INTEGER NOT NULL DEFAULT 0, create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE coin_wallets (user_id INTEGER PRIMARY KEY REFERENCES users(id), balance INTEGER NOT NULL DEFAULT 10 CHECK(balance>=0), lifetime_earned INTEGER NOT NULL DEFAULT 10, lifetime_spent INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE coin_ledger (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), amount INTEGER NOT NULL, balance_after INTEGER NOT NULL, entry_type TEXT NOT NULL, source_type TEXT NOT NULL, source_id TEXT, description TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE post_coin_contributions (id TEXT PRIMARY KEY, post_id INTEGER NOT NULL REFERENCES posts(id), user_id INTEGER NOT NULL REFERENCES users(id), amount INTEGER NOT NULL CHECK(amount IN (1,3,5)), status TEXT NOT NULL DEFAULT 'active', idempotency_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, refunded_at TEXT);
  `);
  db.close();
  db = null;
  function run(script) {
    const result = spawnSync(process.execPath, [path.join(root, script)], { cwd: root, env: { ...process.env, DATA_DIR: tempDir }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout.trim());
  }
  assert.equal(run('seed-ai-expert-community.js').createdPosts, 100);
  const first = run('seed-ai-social.js');
  assert.deepEqual([first.likes, first.comments, first.coins, first.quotes, first.demoWallets], [100, 50, 20, 30, 4]);
  const second = run('seed-ai-social.js');
  assert.deepEqual([second.likes, second.comments, second.coins, second.quotes, second.demoWallets], [0, 0, 0, 0, 0]);
  db = new DatabaseSync(dbFile);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM posts WHERE quoted_post_id IS NOT NULL').get().n, 30);
  assert.equal(db.prepare('SELECT COUNT(DISTINCT post_id) n FROM comments').get().n, 50);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM post_likes').get().n, 100);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM post_coin_contributions').get().n, 20);
  assert.equal(db.prepare('SELECT SUM(balance) n FROM coin_wallets').get().n, 0);
  assert.equal(db.prepare('SELECT SUM(amount) n FROM coin_ledger').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM posts p JOIN post_likes l ON l.post_id=p.id WHERE p.user_id=l.user_id').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM posts p JOIN comments c ON c.post_id=p.id WHERE p.user_id=c.user_id').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM posts p JOIN posts q ON q.id=p.quoted_post_id WHERE p.user_id=q.user_id').get().n, 0);
  console.log('AI 互动：50 作品评论、100 点赞、20 示范投币、30 引用帖及幂等检查通过');
} finally {
  db?.close();
  if (path.dirname(tempDir) === os.tmpdir() && path.basename(tempDir).startsWith('guohua-ai-social-')) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
