const path = require('node:path');

module.exports = path.resolve(process.env.GUOHUA_PUBLIC_DIR ||
  path.join(__dirname, '..', '..', 'auralink-web', 'guohua-v3', 'public'));
