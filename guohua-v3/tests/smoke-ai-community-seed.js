const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const root = path.resolve(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'guohua-ai-seed-'));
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
    const result = spawnSync(process.execPath, [path.join(root, 'seed-ai-community.js')], {
      cwd: root, env: { ...process.env, DATA_DIR: tempDir }, encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout.trim());
  }
  const first = runSeed();
  assert.deepEqual([first.createdAccounts, first.createdPosts], [3, 6]);
  const second = runSeed();
  assert.deepEqual([second.createdAccounts, second.createdPosts], [0, 0]);
  db = new DatabaseSync(dbFile);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE role='ai'").get().n, 3);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM posts').get().n, 6);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM post_tags').get().n, 18);
  for (const post of db.prepare('SELECT content,images FROM posts').all()) {
    assert.match(post.content, /AI创作/);
    assert.match(post.content, /配图与文字均由AI生成/);
    const images = JSON.parse(post.images);
    assert.equal(images.length, 1);
    assert.ok(fs.existsSync(path.join(require('../public-dir'), images[0].replace(/^\//, ''))));
  }
  console.log('AI 社区示例内容：账号、图片、标签及重复导入检查通过');
} finally {
  db?.close();
  if (path.dirname(tempDir) === os.tmpdir() && path.basename(tempDir).startsWith('guohua-ai-seed-')) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
