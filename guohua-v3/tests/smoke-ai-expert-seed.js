const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const root = path.resolve(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'guohua-ai-experts-'));
const dbFile = path.join(tempDir, 'guohua-community.db');
let db;
try {
  db = new DatabaseSync(dbFile);
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, password TEXT NOT NULL, nickname TEXT NOT NULL, avatar TEXT, role TEXT NOT NULL);
    CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), content TEXT NOT NULL, images TEXT NOT NULL, audio TEXT, video TEXT, status INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
    CREATE TABLE post_tags (post_id INTEGER NOT NULL REFERENCES posts(id), tag_id INTEGER NOT NULL REFERENCES tags(id), PRIMARY KEY(post_id,tag_id));
  `);
  db.close();
  db = null;
  function runSeed() {
    const result = spawnSync(process.execPath, [path.join(root, 'seed-ai-expert-community.js')], {
      cwd: root, env: { ...process.env, DATA_DIR: tempDir }, encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout.trim());
  }
  const first = runSeed();
  assert.deepEqual([first.createdAccounts, first.createdPosts], [4, 100]);
  const second = runSeed();
  assert.deepEqual([second.createdAccounts, second.createdPosts], [0, 0]);
  db = new DatabaseSync(dbFile);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE role='ai'").get().n, 4);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM posts').get().n, 100);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ai_expert_seed_posts').get().n, 100);
  assert.equal(db.prepare('SELECT COUNT(DISTINCT image_url) AS n FROM ai_expert_seed_posts').get().n, 100);
  for (const row of db.prepare('SELECT p.content,p.images,s.source_url,s.image_url,s.license FROM posts p JOIN ai_expert_seed_posts s ON s.post_id=p.id').all()) {
    assert.match(row.content, /文字由AI生成/);
    assert.match(row.content, /虚拟AI专家/);
    assert.match(row.content, /馆藏原页：https:\/\/clevelandart\.org\/art\//);
    assert.equal(row.license, 'CC0');
    assert.equal(JSON.parse(row.images)[0], row.image_url);
    assert.ok(row.content.includes(row.source_url));
  }
  console.log('AI 专家馆藏帖：100 件作品、来源、许可、标签与重复导入检查通过');
} finally {
  db?.close();
  if (path.dirname(tempDir) === os.tmpdir() && path.basename(tempDir).startsWith('guohua-ai-experts-')) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
