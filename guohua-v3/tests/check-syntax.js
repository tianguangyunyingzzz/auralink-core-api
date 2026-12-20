const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const publicDir = require('../public-dir');

for (const folder of ['.', 'tests', publicDir, path.join(publicDir, 'assistant')]) {
  for (const file of fs.readdirSync(folder)) {
    if (/\.m?js$/.test(file)) {
      execFileSync(process.execPath, ['--check', path.join(folder, file)], { stdio: 'inherit' });
    }
  }
}
