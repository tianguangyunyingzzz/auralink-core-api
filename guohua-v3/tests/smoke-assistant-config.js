const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

// Exercise the public models handler against a disposable .env, without touching
// the application's configuration, database, or any external service.
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-config-test-'));
const featurePath = path.join(temp, 'assistant-feature.cjs');
const envPath = path.join(temp, '.env');
const keys = ['RAGFLOW_ENABLED', 'RAGFLOW_API_KEY', 'RAGFLOW_DATASET_IDS'];
const originalEnv = Object.fromEntries(keys.map(key => [key, process.env[key]]));
let db;

(async () => {
  try {
    fs.copyFileSync(path.join(__dirname, '..', 'assistant-feature.js'), featurePath);
    fs.writeFileSync(envPath, 'RAGFLOW_ENABLED=true\nRAGFLOW_API_KEY=local-test-placeholder\nRAGFLOW_DATASET_IDS=local-test-dataset\n');
    for (const key of keys) delete process.env[key];
    db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY)');
    const feature = require(featurePath).createAssistantFeature({ db, requireUser: () => ({ id: 1 }) });
    async function models() {
      let status; let payload;
      const response = { writeHead(value) { status = value; }, end(value) { payload = JSON.parse(value); } };
      await feature.handle({ method: 'GET' }, response, new URL('http://localhost/api/assistant/models'));
      assert.equal(status, 200);
      return payload;
    }
    assert.equal((await models()).ragflowAvailable, true, 'File configuration is used when no overrides exist');
    process.env.RAGFLOW_ENABLED = 'false';
    assert.equal((await models()).ragflowAvailable, false, 'An explicit environment false must disable retrieval');
    process.env.RAGFLOW_ENABLED = 'true';
    process.env.RAGFLOW_API_KEY = '';
    assert.equal((await models()).ragflowAvailable, false, 'An empty environment key must override a file key');
    process.env.RAGFLOW_API_KEY = 'environment-test-placeholder';
    process.env.RAGFLOW_DATASET_IDS = '';
    assert.equal((await models()).ragflowAvailable, false, 'An empty environment dataset list must override the file');
    process.env.RAGFLOW_DATASET_IDS = 'environment-test-dataset';
    assert.equal((await models()).ragflowAvailable, true);
    console.log('PASS: Assistant retrieval configuration respects environment overrides, including false and empty values.');
  } finally {
    db?.close();
    for (const key of keys) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    delete require.cache[featurePath];
    if (fs.existsSync(featurePath)) fs.unlinkSync(featurePath);
    if (fs.existsSync(envPath)) fs.unlinkSync(envPath);
    fs.rmdirSync(temp);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
